// Un cobro de Mercado Pago en Invoice.paymentKeys. Lleva la organización porque en Tiendanube y Mercado Libre el
// identificador puede llegar desde el navegador: una empresa no tiene que poder ocupar los cobros de otra
export const getPaymentKey = (organization, paymentId) => `${organization}:${paymentId}`
