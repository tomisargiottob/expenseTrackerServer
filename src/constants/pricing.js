// Precios de la suscripción, en pesos por mes. La app los recibe con los datos del usuario.
// La landing los repite (facturamaLanding/src/config/site.ts): si cambia uno, cambiar el otro.
export const pricing = {
    // Cada CUIT, mientras la cantidad no llegue a un plan
    cuitPrice: 7000,
    // Cada CUIT que supera los que incluye el plan
    extraCuitPrice: 1000,
    maxCuits: 500,
    // Desde qué cantidad se cobra cada plan (from) y cuántos CUIT incluye. El de 30 arranca en 25
    // porque el de 5 con 20 extra saldría $1 menos que 30 CUIT
    plans: [
        { from: 5, cuits: 5, price: 29999 },
        { from: 25, cuits: 30, price: 50000 },
        { from: 50, cuits: 50, price: 69999 },
    ],
}
