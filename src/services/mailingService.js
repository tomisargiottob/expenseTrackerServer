import nodemailer from 'nodemailer'
import { FINAL_CONSUMER_DOCUMENT_TYPE } from '../constants/AFIP';
import { convertDateToDDMMAAAASeparated } from '../utils/dates';
import { formatAmount, formatInvoiceNumber, getInvoiceFileName, getInvoiceLabel } from '../utils/invoiceLabels';
import { getInvoiceTotals } from './invoicePdf';

const TIMEOUT = 15000

class MailService{
    constructor() {
        const port = Number(process.env.MAIL_PORT) || 465
        // El usuario SMTP de Amazon SES no es una dirección: el remitente se indica aparte
        this.from = process.env.MAIL_FROM || process.env.MAIL_USER
        this.transporter = nodemailer.createTransport({
            host: process.env.MAIL_HOST || 'smtp.gmail.com',
            port,
            secure: port === 465,
            requireTLS: port === 587,
            connectionTimeout: TIMEOUT,
            greetingTimeout: TIMEOUT,
            socketTimeout: TIMEOUT,
            auth: {
                user: process.env.MAIL_USER,
                pass: process.env.MAIL_PASSWORD
            }
        });
    }

    async sendInvoice({ to, invoice, cuit, pdf }) {
        const label = getInvoiceLabel(invoice)
        const isIdentified = invoice.destinataryDocumentType !== FINAL_CONSUMER_DOCUMENT_TYPE
        await this.transporter.sendMail({
            from: { name: `${cuit.fullname} (vía Facturama)`, address: this.from },
            to,
            subject: `${label} de ${cuit.fullname}`,
            text: [
                isIdentified ? `Hola, ${invoice.destinatary}:` : 'Hola:',
                `Te enviamos adjunto el comprobante que emitió ${cuit.fullname} (CUIT ${cuit.cuit}).`,
                [
                    `${label} N° ${formatInvoiceNumber(invoice.number, cuit)}`,
                    `Fecha: ${convertDateToDDMMAAAASeparated(invoice.date)}`,
                    `Total: ${formatAmount(getInvoiceTotals(invoice, cuit).total)}`,
                ].join('\n'),
                `Este correo es automático y nadie lee las respuestas. Comunicate directamente con ${cuit.fullname} si tenés alguna consulta.`,
            ].join('\n\n'),
            attachments: [{ filename: getInvoiceFileName(invoice, cuit), content: pdf, contentType: 'application/pdf' }],
        })
    }

    async sendCustomerData({ to, storeName, customer, invoices }) {
        const lines = invoices.map((invoice) =>
            `- ${invoice.invoiceType.replaceAll('_', ' ')} N° ${invoice.number}, del ${convertDateToDDMMAAAASeparated(invoice.date)}, a nombre de ${invoice.destinatary}, documento ${invoice.destinataryDocument}${invoice.mailTo ? `, correo ${invoice.mailTo}` : ''}`)
        await this.transporter.sendMail({
            from: this.from,
            to,
            subject: `Un cliente de ${storeName} pidió sus datos`,
            text: [
                `${customer?.email || 'Un cliente'} pidió a través de Tiendanube los datos que tenés sobre él. Tenés que responderle vos.`,
                lines.length
                    ? `En Facturama guardamos estos comprobantes con sus datos:\n${lines.join('\n')}`
                    : 'En Facturama no guardamos datos de este cliente.',
            ].join('\n\n'),
        })
    }
}

export default MailService
