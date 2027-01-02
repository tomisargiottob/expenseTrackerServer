import AFIPService from "../../services/AFIPService";
import errors from 'common-errors'
import InvoiceService from "../../services/invoiceService"
import CreditNoteService from "../../services/creditNoteService";
import CuitService from "../../services/cuitService";
import CatalogService from "../../services/catalogService";
import InvoiceBatchStore from "../../services/invoiceBatchStore";
import InvoiceDeliveryService, { parseRecipient } from "../../services/invoiceDeliveryService";
import { MANUAL } from "../../constants/invoiceOrigins";
import { withCuitLock } from "../../utils/keyedLock";
import { getMessage } from "./sales";

const afipService = new AFIPService()

const sendDeliveryError = (res, err, fallbackMessage) => {
    if(err instanceof errors.NotFoundError) {
        return res.status(404).json({message: getMessage(err)})
    }
    if(err instanceof errors.ValidationError) {
        return res.status(400).json({message: err.message})
    }
    console.error(err.message)
    return res.status(500).json({message: fallbackMessage})
}

class InvoiceController{

    static async createInvoice(req, res) {
        try {
            const {invoiceData, saveToCatalog, customerId} = req.body;
            const {id} = req.params
            const {organization} = res.locals.user
            const mailTo = parseRecipient(invoiceData.mailTo)
            // Los pone solo el servidor, ya validados
            const serverData = {origin: MANUAL, footerNote: undefined, mailMessage: undefined}
            const [invoice] = await withCuitLock(id, async () => {
                // Con una carga en curso, el número que vio el usuario al abrir el formulario ya se usó
                const number = await InvoiceBatchStore.isActive(id)
                    ? await afipService.getNextInvoiceNumber(id, organization, invoiceData.invoiceType)
                    : invoiceData.number
                return afipService.createAFIPInvoice(id, organization, {...invoiceData, number, mailTo, ...serverData})
            })
            if(saveToCatalog === true) {
                // La factura ya se emitió: si falla no se responde con error, para que no la emitan otra vez
                try {
                    await CatalogService.saveFromInvoice(id, {...invoiceData, mailTo}, customerId)
                } catch (err) {
                    console.error(`No se pudieron guardar el cliente y los productos: ${err.message}`)
                }
            }
            let mailError
            if(mailTo) {
                // La factura ya se emitió: si falla el correo no se responde con error, para que no la emitan otra vez
                try {
                    await InvoiceDeliveryService.sendByEmail(organization, id, invoice._id, mailTo)
                } catch (err) {
                    console.error(err.message)
                    mailError = 'La factura se emitió, pero no pudimos enviar el correo. Podés reenviarla desde la factura.'
                }
            }
            res.status(200).json({message: 'Factura creada con éxito', mailError})
        } catch (err) {
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: getMessage(err)})
            }
            res.status(400).json({message: err.message, reason: err.message})
        }
    }
    static async verifyInvoice(req, res) {
        try {
            const {id, invoiceId} = req.params
            const status = await afipService.verifyInvoice(id, res.locals.user.organization, invoiceId)
            const {cae, caeExpirationDate, reason} = await InvoiceService.one(invoiceId, id)
            res.status(200).json({status, cae, caeExpirationDate, reason})
        } catch (err) {
            res.status(err instanceof errors.NotFoundError ? 404 : 400).json({message: getMessage(err)})
        }
    }
    static async getInvoicePdf(req, res) {
        try {
            const {id, invoiceId} = req.params
            const {fileName, pdf} = await InvoiceDeliveryService.getPdf(res.locals.user.organization, id, invoiceId)
            res.attachment(fileName).type('pdf').send(pdf)
        } catch (err) {
            sendDeliveryError(res, err, 'No se pudo generar el PDF')
        }
    }
    static async sendInvoiceEmail(req, res) {
        try {
            const {id, invoiceId} = req.params
            res.status(200).json(await InvoiceDeliveryService.sendByEmail(res.locals.user.organization, id, invoiceId, req.body.to))
        } catch (err) {
            sendDeliveryError(res, err, 'No se pudo enviar el correo')
        }
    }
    static async getInvoices(req, res) {
        try {
            const {id} = req.params
            const {skip, limit, filter, status, origin, invoiceType, dateFrom, dateTo} = req.query
            const cuit = await CuitService.one(res.locals.user.organization, id)
            if(!cuit){
               throw new errors.NotFoundError('Cuit no registrado en la organizacion')
            }
            const {invoices, count} = await InvoiceService.all(cuit._id, {skip, limit, filter, status, origin, invoiceType, dateFrom, dateTo})
            res.status(200).json({invoices: await CreditNoteService.withCredits(cuit, invoices), count})
        } catch (err) {
            console.log(err)
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: err.message })
            }
            if(err instanceof errors.ValidationError) {
                return res.status(400).json({message: err.message})
            }
            res.status(500).json({message: 'No se han podido recuperar las facturas'})
        }
    }
}

export default InvoiceController