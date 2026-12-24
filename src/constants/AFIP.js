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
