export const invoiceTypes = {
    C: 11,
    A:1,
    B: 6,
    NOTA_CREDITO_A: 3,
    NOTA_CREDITO_B: 8,
    NOTA_CREDITO_C: 13,
}

export const creditTypes = ['NOTA_CREDITO_A','NOTA_CREDITO_B','NOTA_CREDITO_C']

// Condición frente al IVA del receptor (RG 5616). Tabla del manual de WSFEv1.
// Se repite en el frontend (class/Invoice/types/VatConditions.ts).
export const FINAL_CONSUMER = 5

const classAVatConditions = [1, 6, 13, 16]
const classBVatConditions = [4, FINAL_CONSUMER, 7, 8, 9, 10, 15]

export const vatConditionsByClass = {
    A: classAVatConditions,
    B: classBVatConditions,
    C: [...classAVatConditions, ...classBVatConditions],
}

// Los mismos textos que muestra el frontend
export const vatConditionLabels = {
    1: 'Responsable Inscripto',
    4: 'Exento',
    [FINAL_CONSUMER]: 'Consumidor Final',
    6: 'Responsable Monotributo',
    7: 'No Categorizado',
    8: 'Proveedor del Exterior',
    9: 'Cliente del Exterior',
    10: 'IVA Liberado Ley 19.640',
    13: 'Monotributista Social',
    15: 'IVA No Alcanzado',
    16: 'Monotributo Trabajador Independiente Promovido',
}

// Los topes de cada categoría están en el frontend (class/Profile/types/MonotributoCategories.ts)
export const monotributoCategories = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K']

export const DNI_DOCUMENT_TYPE = '96'
// Consumidor final sin identificar
export const FINAL_CONSUMER_DOCUMENT_TYPE = '99'
// Los mismos valores que usa el frontend (class/Invoice/types/DocumentTypes.ts)
export const FINAL_CONSUMER_RECIPIENT = {
    destinatary: 'Consumidor Final',
    destinataryDocumentType: FINAL_CONSUMER_DOCUMENT_TYPE,
    destinataryDocument: '0',
    destinataryVatCondition: FINAL_CONSUMER,
}
// Desde este importe, inclusive, hay que identificar al consumidor final (RG 5866/2026, vigente desde el 1/7/2026)
export const IDENTIFICATION_AMOUNT = 10000000
