import errors from 'common-errors'
import invoiceModel from '../models/invoicer/Invoice'
import { isValidEmail } from '../utils/email'
import { getInvoiceFileName } from '../utils/invoiceLabels'
import { withIssuer } from '../utils/issuer'
import CuitService from './cuitService'
import { ALL_COPIES, createInvoicePdf, ORIGINAL } from './invoicePdf'
import InvoiceService from './invoiceService'
import MailService from './mailingService'

const RESEND_DELAY = 60 * 1000

const mailService = new MailService()

// Vacío es válido: el correo es opcional al crear una factura
export const parseRecipient = (value) => {
    const recipient = typeof value === 'string' ? value.trim() : value
    if (!recipient) return undefined
    if (!isValidEmail(recipient)) throw new errors.ValidationError('El correo electrónico no es válido')
    return recipient
}

class InvoiceDeliveryService {
    static async getApprovedInvoice(organization, cuitId, invoiceId) {
        const cuit = await CuitService.one(organization, cuitId)
        const invoice = await InvoiceService.one(invoiceId, cuitId)
        if (invoice.status !== 'PROCESSED' || !invoice.cae) {
            throw new errors.ValidationError('AFIP todavía no aprobó este comprobante')
        }
        if (invoice.version === 'v1') {
            throw new errors.ValidationError('Este comprobante es de una versión anterior. Descargalo desde la aplicación')
        }
        const invoiceDesign = await CuitService.getInvoiceDesign(organization, cuitId)
        return { invoice, cuit: { ...withIssuer(cuit, invoice), invoiceDesign } }
    }

    static async getPdf(organization, cuitId, invoiceId) {
        const { invoice, cuit } = await this.getApprovedInvoice(organization, cuitId, invoiceId)
        return { fileName: getInvoiceFileName(invoice, cuit), pdf: await createInvoicePdf(invoice, cuit, ALL_COPIES) }
    }

    static async sendByEmail(organization, cuitId, invoiceId, to) {
        const recipient = parseRecipient(to)
        if (!recipient) throw new errors.ValidationError('Ingresá el correo electrónico')
        const { invoice, cuit } = await this.getApprovedInvoice(organization, cuitId, invoiceId)
        const pdf = await createInvoicePdf(invoice, cuit, ORIGINAL)

        // Se marca antes de enviar: dos pedidos a la vez no mandan dos correos
        const mailSentAt = new Date()
        const previous = await invoiceModel.findOneAndUpdate(
            { _id: invoice._id, $or: [{ mailSentAt: null }, { mailSentAt: { $lt: new Date(mailSentAt - RESEND_DELAY) } }] },
            { mailSentAt, mailTo: recipient },
        )
        if (!previous) {
            throw new errors.ValidationError('Este comprobante se envió hace menos de un minuto. Esperá un momento y volvé a intentarlo')
        }
        try {
            await mailService.sendInvoice({ to: recipient, invoice, cuit, pdf })
        } catch (err) {
            console.error(`No se pudo enviar el comprobante ${invoice._id}: ${err.message}`)
            await invoiceModel.updateOne({ _id: invoice._id, mailSentAt }, previous.mailSentAt
                ? { mailSentAt: previous.mailSentAt, mailTo: previous.mailTo }
                : { $unset: { mailSentAt: 1 } })
            throw new errors.ValidationError('No pudimos enviar el correo. Volvé a intentarlo en unos minutos')
        }
        return { mailTo: recipient, mailSentAt }
    }
}

export default InvoiceDeliveryService
