// Comprueba si AFIP nos deja operar por un cliente que nos delegó "Facturación Electrónica".
// Solo consulta: no emite facturas ni toca la base de datos.
//
// npm run check-delegation -- --env production --cert cert.crt --key clave.key --cuit 20111111112 --sale-point 2 [--type C] [--new-ticket]
import dotenv from 'dotenv'
import { createHash } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import AFIPService from '../src/services/AFIPService'
import { requestAccessTicket } from '../src/services/afipAccessTicket'
import { invoiceTypes } from '../src/constants/AFIP'

dotenv.config()

const args = process.argv.slice(2)
const option = (name) => {
    const index = args.indexOf(`--${name}`)
    return index === -1 ? undefined : args[index + 1]
}
const fail = (message) => {
    console.error(message)
    process.exit(1)
}

const environment = option('env')
const cuit = (option('cuit') || '').replace(/\D/g, '')
const salePoint = Number(option('sale-point'))
const invoiceType = (option('type') || 'C').toUpperCase()

if (!['testing', 'production'].includes(environment)) fail('Indicá --env testing o --env production')
if (!option('cert') || !option('key')) fail('Indicá --cert y --key con las rutas del certificado y la clave de nuestro CUIT')
if (cuit.length !== 11) fail('Indicá --cuit con los 11 dígitos del CUIT del cliente')
if (!salePoint) fail('Indicá --sale-point con el punto de venta del cliente')
if (!invoiceTypes[invoiceType]) fail(`--type debe ser uno de: ${Object.keys(invoiceTypes).join(', ')}`)

process.env.AFIP_ENVIRONMENT = environment
const certificate = readFileSync(resolve(option('cert')), 'utf8')
const privateKey = readFileSync(resolve(option('key')), 'utf8')

// El ticket se guarda para poder probar si uno anterior a la delegación también sirve.
// Es una credencial: queda en la carpeta temporal del usuario y vence a las 12 horas.
const certificateId = createHash('sha256').update(certificate).digest('hex').slice(0, 12)
const ticketPath = join(tmpdir(), `facturama-afip-ticket-${environment}-${certificateId}.json`)

const getTicket = async () => {
    if (!args.includes('--new-ticket') && existsSync(ticketPath)) {
        const saved = JSON.parse(readFileSync(ticketPath, 'utf8'))
        if (new Date(saved.expirationTime) > new Date()) return { ...saved, reused: true }
    }
    const ticket = { ...await requestAccessTicket({ certificate, privateKey }), requestedAt: new Date() }
    writeFileSync(ticketPath, JSON.stringify(ticket), { mode: 0o600 })
    return { ...ticket, reused: false }
}

const formatErrors = (result) => [].concat(result?.Errors?.Err || []).map(({ Code, Msg }) => `${Code}: ${Msg}`).join(' | ')
const formatDate = (date) => new Date(date).toLocaleString('es-AR')

try {
    const ticket = await getTicket()
    console.log(`Ticket ${ticket.reused ? 'reutilizado' : 'nuevo'}: pedido ${formatDate(ticket.requestedAt)}, vence ${formatDate(ticket.expirationTime)}`)
    const tokenContent = Buffer.from(ticket.token, 'base64').toString('utf8')
    console.log(`El ticket ${tokenContent.includes('<relation') ? (tokenContent.includes(cuit) ? 'incluye' : 'NO incluye') : 'no permite ver si incluye'} al CUIT del cliente`)

    const service = new AFIPService()
    await service.connectClient()
    const Auth = { Token: ticket.token, Sign: ticket.sign, Cuit: cuit }

    const [{ FEParamGetPtosVentaResult: salePoints }] = await service.soapClient.FEParamGetPtosVentaAsync({ Auth })
    const found = [].concat(salePoints?.ResultGet?.PtoVenta || [])
    console.log('Puntos de venta:', formatErrors(salePoints) || found.map(({ Nro, EmisionTipo, Bloqueado, FchBaja }) => `${Nro} (${EmisionTipo}, bloqueado: ${Bloqueado}, baja: ${FchBaja})`).join(', ') || 'ninguno')

    const [{ FECompUltimoAutorizadoResult: last }] = await service.soapClient.FECompUltimoAutorizadoAsync({ Auth, PtoVta: salePoint, CbteTipo: invoiceTypes[invoiceType] })
    const lastErrors = formatErrors(last)
    console.log(`Último comprobante ${invoiceType}:`, lastErrors || last?.CbteNro)
    console.log(lastErrors ? 'RESULTADO: la delegación todavía no funciona' : 'RESULTADO: la delegación funciona')
    process.exitCode = lastErrors ? 1 : 0
} catch (err) {
    fail(`RESULTADO: AFIP rechazó el pedido. ${err.root?.Envelope?.Body?.Fault?.faultstring || err.message}`)
}
