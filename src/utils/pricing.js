import { pricing } from '../constants/pricing'

// Cuánto se cobra por mes por una cantidad de CUIT y cuántos se habilitan: si el plan incluye más, valen todos.
// La misma cuenta está en el frontend (utils/pricing.ts): si cambia una, cambiar la otra
export const getQuote = (amount) => {
    const plan = pricing.plans.filter(({ from }) => from <= amount).pop()
    if (!plan) return { cuits: amount, price: amount * pricing.cuitPrice }
    const extraCuits = Math.max(amount - plan.cuits, 0)
    return { cuits: plan.cuits + extraCuits, price: plan.price + extraCuits * pricing.extraCuitPrice }
}
