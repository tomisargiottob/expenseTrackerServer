import nodemailer from 'nodemailer'
import pdf from 'pdf-creator-node'
import fs from 'fs'
import { invoiceTypes } from '../constants/AFIP';
import { convertDateToDDMMAAAASeparated } from '../utils/dates';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

class MailService{
    constructor() {
        this.mail = process.env.MAIL_USER
        this.transporter = nodemailer.createTransport({
            host: 'smtp.gmail.com',
            port: 465,
            secure: true,
            auth: {
                user: this.mail,
                pass: process.env.MAIL_PASSWORD
            }
        });
    }

    async createInvoicePDF(invoice, cuit) {
        const filePath = resolve(__dirname, './mailTemplate/invoice.html');
        const html = fs.readFileSync(filePath, "utf8"); 
        const year = invoice.date.getUTCFullYear();
        const month = invoice.date.getUTCMonth();
        const firstDayOfMonth = new Date(Date.UTC(year, month, 1));
        const lastDayOfMonth = new Date(Date.UTC(year, month + 1, 0));
        const document = {
            html: html,
            data: {
                cod: invoice.invoiceType,
                invoiceCode: invoiceTypes[invoice.invoiceType],
                invoiceType:
                  invoice.invoiceType === 'A' ||
                  invoice.invoiceType === 'B' ||
                  invoice.invoiceType === 'C'
                    ? 'FACTURA'
                    : 'NOTA CREDITO',
                fullname: cuit.fullname,
                address: cuit.address,
                initAct: convertDateToDDMMAAAASeparated(cuit.initAct),
                salePoint: cuit.salePoint,
                number: invoice.number.toString().padStart(8, '0'),
                date: convertDateToDDMMAAAASeparated(invoice.date),
                cuit: cuit.cuit,
                perdes: convertDateToDDMMAAAASeparated(firstDayOfMonth),
                perhas: convertDateToDDMMAAAASeparated(lastDayOfMonth),
                destinataryDocument: invoice.destinataryDocument,
                destinatary: invoice.destinatary,
                description: invoice.description,
                units: invoice.units,
                unitValue: invoice.unitValue,
                total: invoice.total,
                cae: invoice.cae,
            },
            type: "buffer",
        };
        let bufferResponse
        try {
            bufferResponse = await pdf.create(document, {
                format: 'A4',
                orientation: 'portrait',
                border: '5mm',
                timeout: 60000,
            });
            console.log(bufferResponse)
        } catch (err) {
            console.log(err.message)
        }
        this.sendMail(bufferResponse, invoice,cuit)
    }

    async sendCustomerData({ to, storeName, customer, invoices }) {
        const lines = invoices.map((invoice) =>
            `- ${invoice.invoiceType.replaceAll('_', ' ')} N° ${invoice.number}, del ${convertDateToDDMMAAAASeparated(invoice.date)}, a nombre de ${invoice.destinatary}, documento ${invoice.destinataryDocument}`)
        await this.transporter.sendMail({
            from: this.mail,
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

    sendMail(fileName, invoice, cuit) {
        let mailOptions = {
            from: this.mail,
            to: invoice.mailTo,
            subject: `Factura de ${cuit.fullname}`,
            text: `Se envía adjunta la factura del día ${convertDateToDDMMAAAASeparated(invoice.date)} emitida a ${invoice.destinatary}`,
            attachments: [
                {
                    filename: 'Factura.pdf',
                    content: fileName,
                    encoding: 'base64'
                }
            ]
        };
        
        this.transporter.sendMail(mailOptions, (error, info) => {
            if (error) {
                console.log(error);
            } else {
                console.log('Correo electrónico enviado: ' + info.response);
            }
        });
    }
}

export default MailService