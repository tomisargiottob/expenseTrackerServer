import PdfPrinter from 'pdfmake'
import { DNI_DOCUMENT_TYPE, FINAL_CONSUMER_DOCUMENT_TYPE, invoiceTypes, vatConditionLabels } from '../constants/AFIP'
import { convertDateToDDMMAAAASeparated } from '../utils/dates'
import { formatAmount, formatInvoiceNumber, getInvoiceLetter, isCreditNote } from '../utils/invoiceLabels'
import { getVatTypes, roundDecimals, vatRates } from '../utils/invoiceTotals'

export const ORIGINAL = ['ORIGINAL']
export const ALL_COPIES = ['ORIGINAL', 'DUPLICADO', 'TRIPLICADO']

const LOGO_SIZE = [200, 60]

const QR_URL = 'https://www.arca.gob.ar/fe/qr/'

const registerTypeLabels = {
    MONOTRIBUTO: 'Responsable Monotributo',
    RESPONSABLE_INSCRIPTO: 'IVA Responsable Inscripto',
}

const printer = new PdfPrinter({
    Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold' },
})

const onlyDigits = (value) => String(value).replace(/\D/g, '')

// La fuente solo tiene los caracteres de Windows-1252: un emoji saldría como símbolos encimados
const toPrintable = (text) => String(text ?? '').normalize('NFC')
    .replace(/[^\x20-\x7E\xA0-\xFF€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]+/gu, ' ').replace(/ {2,}/g, ' ').trim()

const formatDecimal = (value) => value.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const getInvoiceTotals = (invoice, cuit) => {
    const totals = getVatTypes(invoice.items, cuit)
    const { totalAmount, totalIva, notTaxedAmount, excentAmount } = totals
    return { ...totals, total: roundDecimals(totalAmount + totalIva + notTaxedAmount + excentAmount) }
}

// https://www.afip.gob.ar/fe/qr/documentos/QRespecificaciones.pdf
export const getQrText = (invoice, cuit) => {
    const isIdentified = invoice.destinataryDocumentType !== FINAL_CONSUMER_DOCUMENT_TYPE
    const data = {
        ver: 1,
        fecha: new Date(invoice.date).toISOString().substring(0, 10),
        cuit: Number(onlyDigits(cuit.cuit)),
        ptoVta: Number(cuit.salePoint),
        tipoCmp: invoiceTypes[invoice.invoiceType],
        nroCmp: invoice.number,
        importe: getInvoiceTotals(invoice, cuit).total,
        moneda: 'PES',
        ctz: 1,
        ...(isIdentified && {
            tipoDocRec: Number(invoice.destinataryDocumentType),
            nroDocRec: Number(onlyDigits(invoice.destinataryDocument)),
        }),
        tipoCodAut: 'E',
        codAut: Number(invoice.cae),
    }
    return `${QR_URL}?p=${Buffer.from(JSON.stringify(data)).toString('base64')}`
}

const field = (label, value) => ({ text: [{ text: `${label}: `, bold: true }, String(value ?? '')], margin: [0, 2] })

const paddings = { paddingLeft: () => 8, paddingRight: () => 8, paddingTop: () => 5, paddingBottom: () => 5 }
const thinLines = { hLineWidth: () => 0.75, vLineWidth: () => 0.75 }

const box = (content) => ({ table: { widths: ['*'], body: [[content]] }, layout: { ...paddings, ...thinLines } })

// La mitad de lo que queda en la hoja. Con '*', una palabra larga ensancharía la columna y dejaría
// los datos fiscales afuera
const HEADER_COLUMN = 222

// Lo que agrega el usuario. La razón social va siempre: es obligatoria
const getContact = ({ phone, email, website }) => [['Teléfono', phone], ['Correo', email], ['Web', website]]
    .filter(([, value]) => toPrintable(value))
    .map(([label, value]) => field(label, toPrintable(value)))

const getHeader = (invoice, cuit, design) => ({
    table: {
        widths: [HEADER_COLUMN, 44, HEADER_COLUMN],
        body: [[
            {
                stack: [
                    ...(design.logo ? [{ image: design.logo, fit: LOGO_SIZE, alignment: 'center', margin: [0, 0, 0, 6] }] : []),
                    { text: toPrintable(cuit.fullname), style: 'title' },
                    ...(toPrintable(design.tradeName)
                        ? [{ text: toPrintable(design.tradeName), fontSize: 10, alignment: 'center', margin: [0, -4, 0, 8] }]
                        : []),
                    field('Domicilio comercial', toPrintable(cuit.address)),
                    field('Condición frente al IVA', registerTypeLabels[cuit.registerType]),
                    ...getContact(design),
                ],
            },
            {
                stack: [
                    { text: getInvoiceLetter(invoice), fontSize: 24, bold: true },
                    { text: `COD. ${String(invoiceTypes[invoice.invoiceType]).padStart(2, '0')}`, fontSize: 7, bold: true },
                ],
                alignment: 'center',
            },
            {
                stack: [
                    { text: isCreditNote(invoice) ? 'NOTA DE CRÉDITO' : 'FACTURA', style: 'title' },
                    field('Comprobante N°', formatInvoiceNumber(invoice.number, cuit)),
                    field('Fecha de emisión', convertDateToDDMMAAAASeparated(invoice.date)),
                    field('CUIT', cuit.cuit),
                    field('Ingresos Brutos', toPrintable(design.grossIncome) || cuit.cuit),
                    field('Inicio de actividades', convertDateToDDMMAAAASeparated(cuit.initAct)),
                ],
            },
        ]],
    },
    layout: { ...paddings, ...thinLines },
})

// Sin período, a AFIP se le informa la fecha de la factura
const getPeriod = ({ date, startDate, endDate }) => box({
    columns: [
        field('Período facturado desde', convertDateToDDMMAAAASeparated(startDate || date)),
        field('Hasta', convertDateToDDMMAAAASeparated(endDate || date)),
    ],
})

const getRecipientDocument = ({ destinataryDocumentType, destinataryDocument }) => {
    if (destinataryDocumentType === FINAL_CONSUMER_DOCUMENT_TYPE) return field('Documento', 'Sin identificar')
    return field(destinataryDocumentType === DNI_DOCUMENT_TYPE ? 'DNI' : 'CUIT', destinataryDocument)
}

const getRecipient = (invoice, cuit) => {
    // Las facturas viejas no tienen guardada la condición
    const vatCondition = vatConditionLabels[invoice.destinataryVatCondition]
        || (getInvoiceLetter(invoice) === 'A' ? 'Responsable Inscripto' : 'Consumidor Final')
    return box({
        columns: [
            [
                getRecipientDocument(invoice),
                field('Condición frente al IVA', vatCondition),
                field('Condición de venta', 'Otras'),
            ],
            [
                field('Apellido y nombre / Razón social', toPrintable(invoice.destinatary)),
                field('Domicilio', toPrintable(invoice.destinataryAddress) || '-'),
                ...(isCreditNote(invoice) && invoice.asociatedInvoice
                    ? [field('Comprobante asociado', `Factura ${getInvoiceLetter(invoice)} ${formatInvoiceNumber(invoice.asociatedInvoice, { salePoint: invoice.asociatedSalePoint || cuit.salePoint })}`)]
                    : []),
            ],
        ],
        columnGap: 12,
    })
}

// El precio unitario incluye IVA. La A lo muestra neto
const getItems = (invoice) => {
    const showVat = getInvoiceLetter(invoice) === 'A'
    const headers = ['Producto / Servicio', 'Cantidad', 'U. medida', 'Precio unit.', 'Subtotal',
        ...(showVat ? ['Alícuota IVA', 'Subtotal c/IVA'] : [])]
    const rows = invoice.items.map(({ description, units, unitValue, iva }) => {
        const rate = Number(iva) || 0
        const price = showVat ? unitValue / (1 + rate / 100) : unitValue
        return [
            { text: toPrintable(description), alignment: 'left' },
            units.toLocaleString('es-AR'),
            'unidades',
            formatDecimal(price),
            formatDecimal(price * units),
            ...(showVat ? [Number.isNaN(Number(iva)) ? iva : `${rate.toLocaleString('es-AR')}%`, formatDecimal(units * unitValue)] : []),
        ]
    })
    return {
        table: {
            headerRows: 1,
            dontBreakRows: true,
            widths: ['*', ...headers.slice(1).map(() => 'auto')],
            body: [headers.map((text) => ({ text, bold: true, alignment: 'center', fillColor: '#dddddd' })), ...rows],
        },
        layout: { ...paddings, hLineWidth: (index) => (index < 2 ? 0.75 : 0.25), vLineWidth: () => 0 },
        alignment: 'right',
        fontSize: 8,
        margin: [0, 8, 0, 16],
    }
}

const getTotals = (invoice, cuit) => {
    const { total, totalAmount, totalIva, excentAmount, notTaxedAmount, vats } = getInvoiceTotals(invoice, cuit)
    const letter = getInvoiceLetter(invoice)
    const rows = letter === 'A'
        ? [
            ['Importe exento', excentAmount],
            ['Importe no gravado', notTaxedAmount],
            ['Importe neto gravado', totalAmount],
            ...vats.map(({ Id, Importe }) => [`IVA ${vatRates[Id].toLocaleString('es-AR')}%`, Importe]),
        ]
        : [['Subtotal', total]]
    return {
        columns: [
            // RG 5614: en la B, el IVA va informado y no discriminado
            letter === 'B'
                ? {
                    width: '*',
                    stack: [
                        { text: 'Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)', bold: true },
                        field('IVA Contenido', formatAmount(totalIva)),
                        field('Otros Impuestos Nacionales Indirectos', formatAmount(0)),
                    ],
                }
                : { width: '*', text: '' },
            {
                width: 'auto',
                table: {
                    body: [...rows, ['Importe otros tributos', 0], ['Importe total', total]]
                        .map(([label, amount]) => [{ text: `${label}:`, bold: true }, formatAmount(amount)]),
                },
                layout: 'noBorders',
                alignment: 'right',
            },
        ],
        columnGap: 12,
    }
}

const getFooter = (invoice, qrText) => {
    const expiration = invoice.caeExpirationDate // AAAAMMDD
    return {
        columns: [
            { width: 'auto', qr: qrText, fit: 100 },
            { width: '*', text: 'Comprobante autorizado', bold: true, fontSize: 10, margin: [8, 4, 0, 0] },
            {
                width: 'auto',
                stack: [
                    field('CAE N°', invoice.cae),
                    ...(expiration ? [field('Fecha de vto. de CAE', expiration.replace(/^(\d{4})(\d{2})(\d{2})$/, '$3/$2/$1'))] : []),
                ],
                alignment: 'right',
            },
        ],
        margin: [0, 12, 0, 0],
    }
}

// La del CUIT y la de la factura
const getFooterNote = ({ footerNote }) => {
    const lines = (footerNote || '').split('\n').map(toPrintable)
    return lines.some(Boolean) ? [{ text: lines.join('\n'), fontSize: 8, lineHeight: 1.2, margin: [0, 10, 0, 0] }] : []
}

// En el margen inferior de cada hoja: no le quita lugar al comprobante
const getCredit = (invoice) => ({
    text: `${isCreditNote(invoice) ? 'Nota de crédito hecha' : 'Factura hecha'} con Facturama.com.ar`,
    link: 'https://facturama.com.ar',
    fontSize: 6,
    color: '#667085',
    alignment: 'center',
    margin: [0, 10, 0, 0],
})

export const getInvoiceDefinition = (invoice, cuit, copies = ORIGINAL) => {
    const design = cuit.invoiceDesign || {}
    const qrText = getQrText(invoice, cuit)
    return {
        pageSize: 'A4',
        pageMargins: [28, 28, 28, 28],
        defaultStyle: { font: 'Helvetica', fontSize: 9 },
        styles: { title: { fontSize: 14, bold: true, alignment: 'center', margin: [0, 0, 0, 8] } },
        footer: getCredit(invoice),
        content: copies.map((copy, index) => ({
            stack: [
                box({ text: copy, bold: true, fontSize: 12, alignment: 'center' }),
                getHeader(invoice, cuit, design),
                getPeriod(invoice),
                getRecipient(invoice, cuit),
                getItems(invoice),
                // Los totales, el CAE, el QR y la nota no se separan entre dos hojas
                { unbreakable: true, stack: [box(getTotals(invoice, cuit)), getFooter(invoice, qrText), ...getFooterNote(design), ...getFooterNote(invoice)] },
            ],
            ...(index > 0 && { pageBreak: 'before' }),
        })),
    }
}

export const createInvoicePdf = (invoice, cuit, copies) => new Promise((resolve, reject) => {
    const document = printer.createPdfKitDocument(getInvoiceDefinition(invoice, cuit, copies))
    const chunks = []
    document.on('data', (chunk) => chunks.push(chunk))
    document.on('end', () => resolve(Buffer.concat(chunks)))
    document.on('error', reject)
    document.end()
})
