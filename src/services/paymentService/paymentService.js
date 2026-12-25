import mercadopago from './mercadopago'
import CuitModel from '../../models/invoicer/Cuit'
import OrganizationModel from '../../models/Organization'
import errors from 'common-errors'
import { differenceInDays} from 'date-fns'
import { isValidEmail } from '../../utils/email'

const TRIAL_DAYS = 15
// El mismo límite está en el frontend (layouts/Profile)
const MAX_CUITS = 99
// Cuánto vale el último estado consultado para facturar sin volver a preguntarle a Mercado Pago
const STATUS_MAX_AGE = 10 * 60 * 1000
const STATUS_TIMEOUT = 5000

// Precio mensual de cada cuit, en pesos. El frontend muestra este mismo valor.
const getCuitPrice = () => Number(process.env.PRICING_BASIC)

const isExempt = ({ createdAt, freeAccount }) => Boolean(freeAccount) || differenceInDays(new Date(), createdAt) < TRIAL_DAYS

const withTimeout = (promise) => {
    let timer
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Mercado Pago no respondió a tiempo')), STATUS_TIMEOUT)
    })
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

// null si la suscripción ya no existe en Mercado Pago
const fetchStatus = async (suscriptionId) => {
    try {
        const { response } = await withTimeout(mercadopago.preapproval.get(suscriptionId))
        return response.status
    } catch (err) {
        if (err.status === 404) return null
        throw err
    }
}

class PaymentService {
    async createSubscription(amount, user, payerEmail = user.email) {
        if (!Number.isInteger(amount) || amount < 1 || amount > MAX_CUITS) {
            throw new errors.ValidationError(`Ingresá una cantidad de CUIT entre 1 y ${MAX_CUITS}.`)
        }
        const email = typeof payerEmail === 'string' ? payerEmail.trim().toLowerCase() : ''
        if (!isValidEmail(email)) {
            throw new errors.ValidationError('El correo de tu cuenta de Mercado Pago no es válido.')
        }
        const cuits = await CuitModel.count({organization: user.organization})
        if(cuits > amount) {
            throw new errors.ValidationError(`Tenés ${cuits} CUIT registrados. Elegí ${cuits} o más, o eliminá los que no uses.`)
        }
        const organization = await OrganizationModel.findById(user.organization)
        const { suscriptionId } = organization
        const reason = `Suscripción de ${amount} CUIT`
        const auto_recurring = {
            frequency: 1,
            frequency_type: "months",
            transaction_amount: amount * getCuitPrice(),
            currency_id: "ARS"
        }

        const status = suscriptionId ? await fetchStatus(suscriptionId) : null
        // El correo de quien paga no se puede cambiar: si es otro, hace falta una suscripción nueva
        const sameEmail = email === (organization.suscriptionEmail || user.email).toLowerCase()
        const canUpdate = status === 'authorized' || (status === 'pending' && sameEmail)
        if (!canUpdate && ['pending', 'paused'].includes(status)) {
            // Si quedara la anterior, se podría reactivar y se cobrarían las dos
            await mercadopago.preapproval.update({id: suscriptionId, status: 'cancelled'})
        }
        const suscription = canUpdate
            ? await mercadopago.preapproval.update({id: suscriptionId, auto_recurring, reason})
            : await mercadopago.preapproval.create({
                payer_email: email,
                reason,
                external_reference: String(organization._id),
                back_url: "https://app.facturama.com.ar/",
                status: 'pending',
                auto_recurring,
            })

        const { id, status: newStatus } = suscription.response
        const saved = {
            suscriptionId: id,
            suscriptionStatus: newStatus,
            suscriptionCheckedAt: new Date(),
            ...(!canUpdate && {suscriptionEmail: email}),
        }
        // El límite cambia recién cuando Mercado Pago autoriza la suscripción
        await OrganizationModel.updateOne({_id: organization._id}, newStatus === 'authorized'
            ? { $set: {...saved, maxCuits: amount}, $unset: {pendingMaxCuits: 1} }
            : { $set: {...saved, pendingMaxCuits: amount} })
        return suscription
    }
    // Consulta el estado en Mercado Pago, lo guarda y, si está autorizada, habilita la cantidad de cuits pendiente.
    // Si Mercado Pago falla vale el último estado conocido, y sin ninguno se la da por autorizada: no es culpa del cliente.
    async refreshStatus({ _id, suscriptionId, suscriptionStatus, maxCuits, pendingMaxCuits }) {
        let status
        try {
            status = await fetchStatus(suscriptionId)
        } catch (err) {
            console.error(`No se pudo consultar la suscripción ${suscriptionId}: ${err.message}`)
            return { status: suscriptionStatus || 'authorized', maxCuits }
        }
        const saved = { suscriptionStatus: status || 'cancelled', suscriptionCheckedAt: new Date() }
        if (status === 'authorized' && pendingMaxCuits) {
            // El filtro evita pisar una cantidad elegida mientras se consultaba el estado
            await OrganizationModel.updateOne(
                {_id, suscriptionId, pendingMaxCuits},
                { $set: {...saved, maxCuits: pendingMaxCuits}, $unset: {pendingMaxCuits: 1} }
            )
            return { status, maxCuits: pendingMaxCuits }
        }
        await OrganizationModel.updateOne({_id, suscriptionId}, { $set: saved })
        return { status: saved.suscriptionStatus, maxCuits }
    }
    async pauseSuscription(user) {
        const organization = await OrganizationModel.findById(user.organization)
        const { _id, suscriptionId } = organization
        const status = suscriptionId ? await fetchStatus(suscriptionId) : null
        if (status !== 'authorized') {
            throw new errors.ValidationError('No tenés una suscripción activa para detener.')
        }
        await mercadopago.preapproval.update({id: suscriptionId, status: 'paused'})
        await OrganizationModel.updateOne({_id, suscriptionId}, { $set: {suscriptionStatus: 'paused', suscriptionCheckedAt: new Date()} })
    }
    // Si la organización puede facturar. Se consulta en cada factura: por eso reutiliza un estado autorizado reciente
    async isActive(organizationId) {
        const organization = await OrganizationModel.findById(organizationId)
        if (isExempt(organization)) return true
        const { suscriptionId, suscriptionStatus, suscriptionCheckedAt } = organization
        if (!suscriptionId) return false
        if (suscriptionStatus === 'authorized' && Date.now() - new Date(suscriptionCheckedAt).getTime() < STATUS_MAX_AGE) return true
        return (await this.refreshStatus(organization)).status === 'authorized'
    }
    async getSuscriptionData(organizationId) {
        const organization = await OrganizationModel.findById(organizationId)
        const { status, maxCuits } = organization.suscriptionId
            ? await this.refreshStatus(organization)
            : { status: null, maxCuits: organization.maxCuits }
        const hasSubscription = status === 'authorized'
        return {
            maxCuits,
            paymentRequired: !hasSubscription && !isExempt(organization),
            hasSubscription,
            payerEmail: organization.suscriptionEmail || '',
            cuitPrice: getCuitPrice(),
        }
    }
}

export default PaymentService
