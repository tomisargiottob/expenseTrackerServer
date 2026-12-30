import nodemailer from 'nodemailer'
import { FINAL_CONSUMER_DOCUMENT_TYPE, LAST_MONOTRIBUTO_CATEGORY } from '../constants/AFIP';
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
                ...(invoice.mailMessage ? [invoice.mailMessage] : []),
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

    async sendMonotributoAlert({ to, cuit, percent, total, limit }) {
        const { fullname, monotributoCategory: category } = cuit
        // Hacia abajo: con el 99,6% todavía no se llegó al tope
        const reached = `${Math.floor(percent)}%`
        const advice = category === LAST_MONOTRIBUTO_CATEGORY
            ? 'Es la última categoría: si superás el tope, quedás fuera del Monotributo. Consultá con tu contador.'
            : 'Si superás el tope, vas a tener que recategorizarte en ARCA. Ante la duda, consultá con tu contador.'
        await this.transporter.sendMail({
            from: { name: 'Facturama', address: this.from },
            to,
            subject: `${fullname}: ${reached} del tope de la categoría ${category} de Monotributo`,
            text: [
                'Hola:',
                `${fullname} (CUIT ${cuit.cuit}) ya facturó el ${reached} del tope de su categoría de Monotributo.`,
                [
                    `Facturado en los últimos 12 meses: ${formatAmount(total)}`,
                    `Tope de la categoría ${category}: ${formatAmount(limit)}`,
                ].join('\n'),
                advice,
                'El cálculo incluye solo lo que emitiste con Facturama y lo que importaste. Podés cambiar o desactivar estas alertas desde el inicio de Facturama, en “Configurar alertas”.',
            ].join('\n\n'),
        })
    }

    // cuits: [{ fullname, cuit, invoices: [{ destinatary, scheduledFor, total }] }]
    async sendInvoicesToApprove({ to, cuits }) {
        const count = cuits.reduce((total, { invoices }) => total + invoices.length, 0)
        await this.transporter.sendMail({
            from: { name: 'Facturama', address: this.from },
            to,
            subject: count === 1 ? 'Tenés 1 factura para aprobar' : `Tenés ${count} facturas para aprobar`,
            text: [
                'Hola:',
                count === 1 ? 'Esta factura recurrente espera tu aprobación:' : 'Estas facturas recurrentes esperan tu aprobación:',
                ...cuits.map(({ fullname, cuit, invoices }) => [
                    `${fullname} (CUIT ${cuit})`,
                    ...invoices.map(({ destinatary, scheduledFor, total }) =>
                        `- ${destinatary}, del ${convertDateToDDMMAAAASeparated(scheduledFor)}: ${formatAmount(total)}`),
                ].join('\n')),
                'No se emiten hasta que las apruebes. Entrá a https://app.facturama.com.ar/overview y abrí las que están para aprobar.',
            ].join('\n\n'),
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
