export const DNI = '96'
export const CUIT = '80'

export const round = (amount) => Math.round(amount * 100) / 100

export const getItemsTotal = (items) => round(items.reduce((sum, { units, unitValue }) => sum + units * unitValue, 0))

export const getDocumentType = (document) => {
    if (document.length === 11) return CUIT
    if ([7, 8].includes(document.length)) return DNI
    return ''
}
