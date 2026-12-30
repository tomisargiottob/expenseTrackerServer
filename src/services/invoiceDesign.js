import errors from 'common-errors'
import { FINAL_CONSUMER, FINAL_CONSUMER_DOCUMENT_TYPE } from '../constants/AFIP'
import { toArgentineDay } from '../utils/dates'
import { isValidEmail } from '../utils/email'
import { createInvoicePdf } from './invoicePdf'

// Los límites se repiten en el frontend (layouts/InvoiceDesign)
const textFields = {
    tradeName: { label: 'El nombre de fantasía', maxLength: 60 },
    phone: { label: 'El teléfono', maxLength: 40 },
    email: { label: 'El correo electrónico', maxLength: 100 },
    website: { label: 'El sitio web o Instagram', maxLength: 100 },
    grossIncome: { label: 'El número de Ingresos Brutos', maxLength: 40 },
    footerNote: { label: 'La nota al pie', maxLength: 300 },
}
const MAX_NOTE_LINES = 4
const MAIL_MESSAGE = { label: 'El mensaje del correo', maxLength: 1000 }

// El generador del PDF toma cualquier otro texto como la ruta de un archivo del servidor
const LOGO = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/
const MAX_LOGO_LENGTH = 70000

const SAMPLE_COPIES = ['VISTA PREVIA - SIN VALIDEZ FISCAL']

const parseText = (value, { label, maxLength }) => {
    if (value === undefined || value === null) return ''
    if (typeof value !== 'string') throw new errors.ValidationError(`${label} no es válido`)
    const text = value.replace(/\r\n?/g, '\n').trim()
    if (text.length > maxLength) throw new errors.ValidationError(`${label} puede tener hasta ${maxLength} caracteres`)
    return text
}

const parseLogo = (value) => {
    if (!value) return ''
    if (typeof value !== 'string' || !LOGO.test(value)) throw new errors.ValidationError('El logo no es una imagen válida')
    if (value.length > MAX_LOGO_LENGTH) throw new errors.ValidationError('El logo es demasiado pesado')
    return value
}

const parseNote = (value, label) => {
    const note = parseText(value, { ...textFields.footerNote, label })
    if (note.split('\n').length > MAX_NOTE_LINES) throw new errors.ValidationError(`${label} puede tener hasta ${MAX_NOTE_LINES} renglones`)
    return note
}

// Los que agrega el usuario a una factura. La nota se imprime debajo de la del CUIT
export const parseInvoiceMessages = ({ footerNote, mailMessage }) => ({
    footerNote: parseNote(footerNote, 'El mensaje al pie de la factura'),
    mailMessage: parseText(mailMessage, MAIL_MESSAGE),
})

// Solo los campos conocidos: el resto de lo que llegue se descarta
export const parseInvoiceDesign = (data) => {
    const design = { logo: parseLogo(data?.logo) }
    for (const [name, rules] of Object.entries(textFields)) design[name] = parseText(data?.[name], rules)
    if (design.email && !isValidEmail(design.email)) throw new errors.ValidationError('El correo electrónico no es válido')
    parseNote(design.footerNote, textFields.footerNote.label)
    return design
}

const getSampleInvoice = ({ registerType }) => ({
    number: 1,
    date: toArgentineDay(new Date()),
    invoiceType: registerType === 'MONOTRIBUTO' ? 'C' : 'B',
    destinatary: 'Consumidor Final',
    destinataryDocumentType: FINAL_CONSUMER_DOCUMENT_TYPE,
    destinataryDocument: '0',
    destinataryVatCondition: FINAL_CONSUMER,
    cae: '00000000000000',
    items: [{ description: 'Producto de ejemplo', units: 1, unitValue: 12100, iva: '21' }],
})

export const createSamplePdf = async (cuit, invoiceDesign) => {
    try {
        return await createInvoicePdf(getSampleInvoice(cuit), { ...cuit, invoiceDesign }, SAMPLE_COPIES)
    } catch (err) {
        // Sin logo, el error no es por lo que cargó el usuario
        if (!invoiceDesign.logo) throw err
        console.error(err)
        throw new errors.ValidationError('No pudimos usar ese logo. Probá con otra imagen')
    }
}
