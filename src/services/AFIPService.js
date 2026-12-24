import forge from 'node-forge';
import { createClientAsync } from 'soap';
import cuitTokenModel from "../models/invoicer/CuitTokens";
import xml2js from 'xml2js';
import {dirname, resolve} from 'path'
import errors from 'common-errors'

import { fileURLToPath } from 'url';
import { creditTypes, invoiceTypes } from '../constants/AFIP';
import { convertDateToAAAAMMDD, parseStringResponse, toArgentineDay } from '../utils/dates';
import { resolveVatCondition } from '../utils/vatCondition';
import cuitModel from '../models/invoicer/Cuit';
import invoiceModel from '../models/invoicer/Invoice';
import salesAccountModel from '../models/invoicer/SalesAccount';
import BalanceService from './balanceService';
import { getDelegatedTicket } from './delegatedTicket';

const __dirname = dirname(fileURLToPath(import.meta.url));

const xmlParser = new xml2js.Parser({
	normalizeTags: true,
	normalize: true,
	explicitArray: false,
	attrkey: 'header',
	tagNameProcessors: [key => key.replace('soapenv:', '')]
});

function roundDecimals(number) {
  return +Math.round(+number * 100) /100
}

// Une los mensajes de error que devuelve AFIP. Vacío si no hay errores.
function getAFIPErrors(response) {
  return [].concat(response?.Errors?.Err || []).map((err) => parseStringResponse(err.Msg)).join(', ')
}

function sumObjectsById(objects) {
  const result = {};

  objects.forEach(obj => {
    const { Id, BaseImp, Importe } = obj;
    if (!result[Id]) {
      result[Id] = { Id, BaseImp: +BaseImp, Importe: +Importe };
    } else {
      result[Id].BaseImp += +BaseImp;
      result[Id].Importe += +Importe;
    }
  });

  const summedObjects = Object.values(result);

  return summedObjects.map((ivaValue) =>({
    Id: ivaValue.Id,
    BaseImp: roundDecimals(ivaValue.BaseImp),
    Importe: roundDecimals(ivaValue.Importe),
  }))
}

const vatCodes = {
  0: 3,
  10.5: 4,
  21: 5,
  27: 6,
  5: 8,
  2.5: 9
}

// Error 602 de AFIP: el comprobante consultado no existe
const NOT_FOUND_CODE = 602
// Antes de este tiempo AFIP todavía puede estar procesando la factura
const VERIFICATION_DELAY = 2 * 60 * 1000

const getAuth = (authorization, cuit) => ({
  Token: authorization.token,
  Sign: authorization.sign,
  Cuit: cuit.cuit.replaceAll('-',''),
})

// La venta de la que sale la factura. Una nota de crédito no ocupa la venta
async function getSaleData({saleOrder, invoiceType}, cuitId) {
  if(!saleOrder || creditTypes.includes(invoiceType)) return {}
  const channel = String(saleOrder.channel)
  const accountId = String(saleOrder.accountId)
  const orderId = String(saleOrder.orderId)
  const account = await salesAccountModel.findOne({channel, accountId, cuit: cuitId})
  if(!account) {
    throw new errors.NotFoundError('La cuenta no está conectada a este CUIT')
  }
  return {saleOrder: {channel, accountId, orderId, number: saleOrder.number}, saleKey: `${channel}:${accountId}:${orderId}`}
}

// Error 600: el CUIT no figura entre los que nos delegaron la facturación
const isMissingDelegation = (message) => /lista de relaciones/i.test(message)

const DEBUG = false
class AFIPService {
  constructor() {
  }
    async getCuitToken(id, organization) {
      const cuit = await cuitModel.findOne({_id: id, organization})
      if(!cuit){
        throw new errors.NotFoundError('Cuit no registrado en la empresa')
      }
      if(DEBUG) {
        const date = new Date();
        const expirationTime = new Date(date.getTime() + 600000)
        return {
          token: 'test',
          cuit: cuit._id,
          expirationTime
        }
      }
      if(cuit.delegated) {
        if(!cuit.delegationApprovedAt) {
          throw new errors.ValidationError('Todavía no confirmamos la delegación de este CUIT. Si ya la hiciste en ARCA, avisanos por WhatsApp.')
        }
        return getDelegatedTicket(cuit.delegationApprovedAt)
      }
      const cuitToken = await cuitTokenModel.findOne({cuit: cuit._id})
      if(cuitToken && new Date(cuitToken.expirationTime).getTime() > new Date().getTime()) {
        return cuitToken.toJSON()
      }
      const date = new Date();
      const expirationDate = new Date(date.getTime() + 600000)
      const tra = (`<?xml version="1.0" encoding="UTF-8" ?>
        <loginTicketRequest version="1.0">
          <header>
            <uniqueId>${Math.floor(date.getTime() / 1000)}</uniqueId>
            <generationTime>${new Date(date.getTime() - 600000).toISOString()}</generationTime>
            <expirationTime>${expirationDate.toISOString()}</expirationTime>
          </header>
          <service>wsfe</service>
        </loginTicketRequest>`).trim(); 

      const privateKey = cuit.privateKey
      const certificate = cuit.certificate
  
      const p7 = forge.pkcs7.createSignedData();
      p7.content = forge.util.createBuffer(tra, "utf8");
      p7.addCertificate(certificate);
      p7.addSigner({
        authenticatedAttributes: [{
          type: forge.pki.oids.contentType,
          value: forge.pki.oids.data,
        }, 
        {
          type: forge.pki.oids.messageDigest
        }, 
        {
          type: forge.pki.oids.signingTime, 
          value: new Date()
        }],
        certificate,
        digestAlgorithm: forge.pki.oids.sha256,
        key: privateKey,
      });
      p7.sign();
      const bytes = forge.asn1.toDer(p7.toAsn1()).getBytes();
      const signedTRA = Buffer.from(bytes, "binary").toString("base64");
      let endpoint;
      if (process.env.AFIP_ENVIRONMENT === 'testing') {
        endpoint = process.env.AFIP_LOGIN_ENDPOINT_TESTING 
      } else {
        endpoint = process.env.AFIP_LOGIN_ENDPOINT
      }
      const soapClientOptions = { disableCache:true, endpoint };
      const WSAA_WSDL = resolve(__dirname, 'wsaa.wsdl');

      const soapClient = await createClientAsync(WSAA_WSDL, soapClientOptions);

      const loginArguments = { in0: signedTRA };
      
      const [ loginCmsResult ] = await soapClient.loginCmsAsync(loginArguments)

      const response = await xmlParser.parseStringPromise(loginCmsResult.loginCmsReturn); 
      const parsedResponse = {
        ...response.loginticketresponse.credentials,
        expirationTime: expirationDate
      }
      await cuitTokenModel.create({...parsedResponse, cuit: cuit._id })
      return parsedResponse
    }

    // Lo que recibe el navegador al conectar un CUIT
    async login(id, organization) {
      const ticket = await this.getCuitToken(id, organization)
      const cuit = await cuitModel.findOne({_id: id, organization})
      if(!cuit.delegated) return ticket
      // El ticket se obtiene aunque falte la delegación: hay que consultar algo de este CUIT para saber si funciona
      try {
        await this.getNextInvoiceNumber(id, organization, cuit.registerType === 'MONOTRIBUTO' ? 'C' : 'B')
      } catch (err) {
        if(!isMissingDelegation(err.message)) throw err
        throw new errors.ValidationError('ARCA no reconoce la delegación de este CUIT. Revisá que nos hayas delegado “Facturación Electrónica” o volvé a intentarlo más tarde.')
      }
      // Sin token ni sign: con ellos se podría facturar por cualquier CUIT que nos delegó
      return { expirationTime: ticket.expirationTime }
    }

    getVatTypes(vatTotals, cuit) {
      let totalIva = 0
      let totalAmount = 0
      let excentAmount = 0
      let notTaxedAmount = 0
      let vats = vatTotals.reduce((vatData, {units, unitValue, iva}) => {
        const total = units * unitValue
        if (iva.toString().toLowerCase() === 'exento') {
          excentAmount += total
          return vatData
        }
        if (iva.toString().toLowerCase() === 'no gravado') {
          notTaxedAmount += total
          return vatData
        }
        const vatType = (iva ?? cuit.vat) / 100
        const ivaImport = ((total / (1+vatType)) * vatType).toFixed(2)
        const netAmount = (total / (1+vatType)).toFixed(2)
        totalIva += +ivaImport
        totalAmount += +netAmount
        vatData.push({
          'Id' 		: vatCodes[iva ?? cuit.vat], // Id del tipo de IVA (ver tipos disponibles) 
          'BaseImp' 	: +netAmount, // Base imponible
          'Importe' 	: +ivaImport // Importe 
        })
        return vatData
      },[])

      vats = sumObjectsById(vats)
      return {
        excentAmount,
        notTaxedAmount,
        totalIva: roundDecimals(totalIva),
        totalAmount: roundDecimals(totalAmount),
        vats,
      }
    }

    async createAFIPInvoice(cuitId, organization, data) {
      try {
        const cuit = await cuitModel.findOne({organization, _id: cuitId})
        if(!cuit) {
          throw new errors.NotFoundError('Cuit no registrado para el usuario')
        }
        if(creditTypes.includes(data.invoiceType) && !data.asociatedInvoice) {
          throw new errors.ValidationError('No sabemos a qué factura corresponde la nota de crédito. Generala desde la factura original')
        }
        const destinataryVatCondition = resolveVatCondition(data)
        const sale = await getSaleData(data, cuitId)
        const authorization = await this.getCuitToken(cuitId, organization)
        data.number = parseInt(data.number)
        data.date = toArgentineDay(data.date)
        data.startDate = toArgentineDay(data.startDate)
        data.endDate = toArgentineDay(data.endDate)
        const invoice = await this.saveInvoice({...data, saleOrder: undefined, saleKey: undefined, ...sale, destinataryVatCondition, cuit: cuitId})
        const {totalAmount, totalIva, vats, notTaxedAmount, excentAmount } = this.getVatTypes(data.items,cuit)
        const parsedData = {
          'CantReg' 		: 1,
          'PtoVta' 		: cuit.salePoint,
          'CbteTipo' 		: invoiceTypes[data.invoiceType.toUpperCase()],
          'Concepto' 		: 3,
          'DocTipo' 		: data.destinataryDocumentType,
          'DocNro' 		: parseInt(data.destinataryDocument), // Numero de documento del comprador
          'CbteDesde' 	: data.number, // Numero de comprobante o numero del primer comprobante en caso de ser mas de uno
          'CbteHasta' 	: data.number, // Numero de comprobante o numero del ultimo comprobante en caso de ser mas de uno
          'CbteFch' 		: convertDateToAAAAMMDD(data.date), // (Opcional) Fecha del comprobante (yyyymmdd) o fecha actual si es nulo
          'ImpTotal' 		: roundDecimals(totalAmount + totalIva + notTaxedAmount + excentAmount), // Importe total del comprobante
          'ImpTotConc' 	: notTaxedAmount, //importe no gravado
          'ImpNeto' 		: data.invoiceType === 'C' || data.invoiceType === 'NOTA_CREDITO_C' ? totalAmount + totalIva : totalAmount, // Importe neto gravado
          'ImpOpEx' 		: excentAmount, // importe exento
          'ImpIVA' 		: data.invoiceType === 'C' || data.invoiceType === 'NOTA_CREDITO_C' ? '0' : totalIva, //Importe total de IVA
          'ImpTrib' 		: 0,
          'FchServDesde' 	: convertDateToAAAAMMDD(data.startDate || data.date), // (Opcional) Fecha de inicio del servicio (yyyymmdd), obligatorio para Concepto 2 y 3
          'FchServHasta' 	: convertDateToAAAAMMDD(data.endDate || data.date), // (Opcional) Fecha de fin del servicio (yyyymmdd), obligatorio para Concepto 2 y 3
          'FchVtoPago' 	: convertDateToAAAAMMDD(data.date), // (Opcional) Fecha de vencimiento del servicio (yyyymmdd), obligatorio para Concepto 2 y 3
          'MonId' 		: 'PES', 
          'MonCotiz' 		: 1, 
          'CondicionIVAReceptorId' : destinataryVatCondition, // El orden importa: va después de MonCotiz
          ...(data.invoiceType === 'C' || data.invoiceType === 'NOTA_CREDITO_C' ? {} :
          {
            'Iva':  vats
          }),
        };
        if(creditTypes.includes(data.invoiceType)) {
          parsedData['CbtesAsoc'] = [ // (Opcional) Comprobantes asociados
            {
              'Tipo' 		: invoiceTypes[data.invoiceType.slice(-1)], // Tipo de la factura que se acredita: la de la misma letra
              'PtoVta' 	: cuit.salePoint,
              'Nro' 		: data.asociatedInvoice, // Numero de comprobante
            }
          ]
        }

        const req = {
          'FeCAEReq' : {
            'FeCabReq' : {
              'CantReg' 	: parsedData['CbteHasta'] - parsedData['CbteDesde'] + 1,
              'PtoVta' 	: parsedData['PtoVta'],
              'CbteTipo' 	: parsedData['CbteTipo']
            },
            'FeDetReq' : { 
              'FECAEDetRequest' : parsedData
            }
          }
        };
    
        delete parsedData['CantReg'];
        delete parsedData['PtoVta'];
        delete parsedData['CbteTipo'];
    
        if (parsedData['Tributos']) 
          parsedData['Tributos'] = { 'Tributo' : parsedData['Tributos'] };
    
        if (parsedData['Iva']) 
          parsedData['Iva'] = { 'AlicIva' : parsedData['Iva'] };
        
        if (parsedData['CbtesAsoc']) 
          parsedData['CbtesAsoc'] = { 'CbteAsoc' : parsedData['CbtesAsoc'] };
        
        if (parsedData['Compradores']) 
          parsedData['Compradores'] = { 'Comprador' : parsedData['Compradores'] };
    
        if (parsedData['Opcionales']) 
          parsedData['Opcionales'] = { 'Opcional' : parsedData['Opcionales'] };
        
        await this.connectClient()
    
        let [ result ] = await this.soapClient['FECAESolicitarAsync']({...req, Auth: {Sign: authorization.sign, Token: authorization.token, Cuit: cuit.cuit.replaceAll('-','')}});

        const response = result.FECAESolicitarResult
        // Si falla la autenticación o la validación general, AFIP responde solo con Errors, sin FeCabResp
        if(!response?.FeCabResp || response.FeCabResp.Resultado === 'R') {
          const afipErrors = getAFIPErrors(response)
          const observations = response?.FeDetResp?.FECAEDetResponse?.[0]?.Observaciones?.Obs?.map((obs)=>  parseStringResponse(obs.Msg)) || []
          const errorReason = [afipErrors, ...observations].filter(Boolean).join(', ') || 'AFIP rechazó la factura sin indicar el motivo'
          await invoiceModel.updateOne({_id: invoice._id}, {status: 'REJECTED', reason: errorReason, ...(sale.saleKey ? {$unset: {saleKey: 1}} : {}) })
          throw new Error(errorReason)
        }
        await invoiceModel.updateOne({_id: invoice._id},{status: 'PROCESSED', cae: result.FECAESolicitarResult?.FeDetResp?.FECAEDetResponse[0]?.CAE, caeExpirationDate: result.FECAESolicitarResult?.FeDetResp?.FECAEDetResponse[0]?.CAEFchVto})
        await BalanceService.create({date: data.date, amount: creditTypes.includes(data.invoiceType) ? -(totalAmount + totalIva) : (totalAmount + totalIva), cuit: cuitId })
        return [invoice, cuit];
      } catch (err) {
        console.error(err.message)
        throw err
      }
    }
    
    async saveInvoice(invoiceData) {
      try {
        return await invoiceModel.create(invoiceData)
      } catch (err) {
        if(err.code === 11000) {
          throw new errors.ValidationError('Esta venta ya tiene una factura')
        }
        throw err
      }
    }

    // Una factura queda pendiente si se corta la conexión antes de recibir la respuesta. AFIP pudo haberla emitido o no
    async verifyInvoice(cuitId, organization, invoiceId) {
      const cuit = await cuitModel.findOne({organization, _id: cuitId})
      if(!cuit) {
        throw new errors.NotFoundError('Cuit no registrado para el usuario')
      }
      const invoice = await invoiceModel.findOne({_id: invoiceId, cuit: cuitId})
      if(!invoice) {
        throw new errors.NotFoundError('Factura no encontrada')
      }
      if(invoice.status !== 'PENDING') return invoice.status
      if(Date.now() - new Date(invoice.createdAt).getTime() < VERIFICATION_DELAY) {
        throw new errors.ValidationError('AFIP todavía puede estar procesando la factura. Esperá dos minutos y volvé a verificar')
      }

      const authorization = await this.getCuitToken(cuitId, organization)
      await this.connectClient()
      const [ result ] = await this.soapClient['FECompConsultarAsync']({
        Auth: getAuth(authorization, cuit),
        FeCompConsReq: {CbteTipo: invoiceTypes[invoice.invoiceType], CbteNro: invoice.number, PtoVta: cuit.salePoint},
      });
      const response = result.FECompConsultarResult
      const found = response?.ResultGet
      const notFound = [].concat(response?.Errors?.Err || []).some((err) => Number(err.Code) === NOT_FOUND_CODE)
      // Sin una respuesta clara no se libera la venta: se podría facturar dos veces
      if(!found && !notFound) {
        throw new Error(getAFIPErrors(response) || 'AFIP no respondió la consulta. Volvé a intentarlo')
      }

      const {totalAmount, totalIva, notTaxedAmount, excentAmount} = this.getVatTypes(invoice.items, cuit)
      const total = roundDecimals(totalAmount + totalIva + notTaxedAmount + excentAmount)
      // Con ese número pudo haberse emitido otra factura
      const isSameInvoice = found && roundDecimals(found.ImpTotal) === total
        && Number(found.DocNro) === parseInt(invoice.destinataryDocument)
      const update = isSameInvoice
        ? {status: 'PROCESSED', cae: found.CodAutorizacion, caeExpirationDate: found.FchVto}
        : {status: 'REJECTED', reason: 'AFIP no recibió la factura', $unset: {saleKey: 1}}
      const { modifiedCount } = await invoiceModel.updateOne({_id: invoice._id, status: 'PENDING'}, update)
      // Si otra verificación se adelantó, el balance ya está registrado
      if(modifiedCount && isSameInvoice) {
        const amount = totalAmount + totalIva
        await BalanceService.create({date: invoice.date, amount: creditTypes.includes(invoice.invoiceType) ? -amount : amount, cuit: cuitId})
      }
      return update.status
    }

    async connectClient() {
      if(!this.soapClient) {
        let soapClientOptions = { 
          disableCache: true, 
          forceSoap12Headers: this.soapv12
        };
        let WSFE_WSDL;
        if (process.env.AFIP_ENVIRONMENT === 'testing') {
          WSFE_WSDL = resolve(__dirname,'wsdl_test', 'wsfe.wsdl');
        } else {
          WSFE_WSDL = resolve(__dirname,'wsdl_production', 'wsfe.wsdl');
        }
        this.soapClient = await createClientAsync(WSFE_WSDL, soapClientOptions);
        if(process.env.AFIP_ENVIRONMENT === 'testing') {
          this.soapClient.setEndpoint(process.env.AFIP_SERVICE_TESTING);
        } else {
          this.soapClient.setEndpoint(process.env.AFIP_SERVICE);
        }
      }
    }

    async getNextInvoiceNumber(cuitId, organization, invoiceType) {
      const cuit = await cuitModel.findOne({_id: cuitId, organization})
      if(!cuit) {
        throw new errors.NotFoundError('Cuit no registrado para el usuario')
      }
      const authorization = await this.getCuitToken(cuitId, organization)
      const req = {
        'PtoVta' 	: cuit.salePoint,
        'CbteTipo' 	: invoiceTypes[invoiceType.toUpperCase()]
      };
      await this.connectClient()

      let [ result ] = await this.soapClient['FECompUltimoAutorizadoAsync']({...req, Auth: {Sign: authorization.sign, Token: authorization.token, Cuit: cuit.cuit.replaceAll('-','')}});
      const response = result.FECompUltimoAutorizadoResult
      const afipErrors = getAFIPErrors(response)
      if(afipErrors) {
        throw new Error(afipErrors)
      }
      return +response?.CbteNro + 1;
    }
}

export default AFIPService