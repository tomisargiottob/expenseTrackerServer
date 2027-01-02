import errors from 'common-errors'

// Código de área y número, 10 dígitos: sin +54, 9, 0 ni 15. Sin teléfono devuelve null.
// Las reglas se repiten en el frontend (utils/phone.ts)
export const parsePhone = (value) => {
    if (value === null || (typeof value === 'string' && !value.trim())) return null
    let phone = typeof value === 'string' ? value.replace(/[\s().+-]/g, '') : ''
    for (const prefix of [/^54/, /^9/, /^0/]) {
        if (phone.length > 10) phone = phone.replace(prefix, '')
    }
    if (!/^(?!15)[1-9]\d{9}$/.test(phone)) {
        throw new errors.ValidationError('Ingresá el WhatsApp con código de área, sin el 0 ni el 15. Por ejemplo, 351 1234567')
    }
    return phone
}
