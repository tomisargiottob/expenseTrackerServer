import errors from 'common-errors'
import { FINAL_CONSUMER, vatConditionsByClass } from '../constants/AFIP'

const DNI = '96'

const getInvoiceClass = (invoiceType) => invoiceType.toUpperCase().slice(-1)

// Devuelve el código que exige AFIP en CondicionIVAReceptorId (error 10246 si falta).
// Si falta, se asume Consumidor Final solo con DNI: con un CUIT no se puede adivinar.
export const resolveVatCondition = ({ invoiceType, destinataryDocumentType, destinataryVatCondition }) => {
    const invoiceClass = getInvoiceClass(invoiceType)
    const allowedConditions = vatConditionsByClass[invoiceClass] || []

    if ([undefined, null, ''].includes(destinataryVatCondition)) {
        if (String(destinataryDocumentType) === DNI && allowedConditions.includes(FINAL_CONSUMER)) {
            return FINAL_CONSUMER
        }
        throw new errors.ValidationError('Indicá la condición frente al IVA del destinatario')
    }

    const vatCondition = Number(destinataryVatCondition)
    if (!allowedConditions.includes(vatCondition)) {
        throw new errors.ValidationError(`La condición frente al IVA del destinatario no es válida para un comprobante ${invoiceClass}`)
    }
    return vatCondition
}
