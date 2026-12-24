import mercadopago from './mercadopago'
import CuitModel from '../../models/invoicer/Cuit'
import OrganizationModel from '../../models/Organization'
import errors from 'common-errors'
import { differenceInDays} from 'date-fns'

// Precio mensual de cada cuit, en pesos. El frontend muestra este mismo valor.
const getCuitPrice = () => Number(process.env.PRICING_BASIC)

class PaymentService {
    constructor() {
        this.service = mercadopago
    }
    async createSubscription(amount, user) {
        const cuits = await CuitModel.count({organization: user.organization})
        const organization = await OrganizationModel.findById(user.organization)
        if(cuits > amount) {
            throw new errors.ValidationError('Se tienen mas cuits registrados de los que se desea suscribir, por favor modifique la cantidad o elimine los cuits que no desea mantener')
        }
        const preference = {
            payer_email: user.email,
            reason: `Suscripcion de ${amount} cuits`,
            external_reference: "",
            back_url: "https://www.app.facturama.com.ar/",
            auto_recurring: {
              frequency: 1,
              frequency_type: "months",
              transaction_amount: amount * getCuitPrice(),
              currency_id: "ARS"
            }
        };
        let paymentUrl;
        if(!organization.suscriptionId) {
            paymentUrl = await mercadopago.preapproval.create(preference)
        } else {
            const oldSuscriptions = await mercadopago.preapproval.get(organization.suscriptionId)
            if(!oldSuscriptions || ['cancelled', 'paused'].includes(oldSuscriptions.response.status)) {
                paymentUrl = await mercadopago.preapproval.create(preference)
            } else {
                paymentUrl = await mercadopago.preapproval.update({id: organization.suscriptionId,auto_recurring: preference.auto_recurring, reason: preference.reason})
            }
        }
        // El límite cambia recién cuando Mercado Pago autoriza la suscripción
        const limits = paymentUrl.response.status === 'authorized'
            ? { $set: {suscriptionId: paymentUrl.response.id, maxCuits: amount}, $unset: {pendingMaxCuits: 1} }
            : { $set: {suscriptionId: paymentUrl.response.id, pendingMaxCuits: amount} }
        await OrganizationModel.updateOne({_id: organization._id}, limits)
        return paymentUrl
    }
    // Consulta el estado en Mercado Pago y, si está autorizada, habilita la cantidad de cuits pendiente.
    async isSuscriptionAuthorized(organization, organizationStatus) {
        const currentSuscription = await mercadopago.preapproval.get(organization.suscriptionId)
        if (currentSuscription.response.status !== 'authorized') return false
        const { pendingMaxCuits } = organization
        if (pendingMaxCuits) {
            // El filtro evita pisar una cantidad elegida mientras se consultaba el estado
            await OrganizationModel.updateOne(
                {_id: organization._id, suscriptionId: organization.suscriptionId, pendingMaxCuits},
                { $set: {maxCuits: pendingMaxCuits}, $unset: {pendingMaxCuits: 1} }
            )
            organizationStatus.maxCuits = pendingMaxCuits
        }
        return true
    }
    async pauseSuscription(user) {
        const organization = await OrganizationModel.findById(user.organization)
        await mercadopago.preapproval.update({id: organization.suscriptionId, status: 'paused'})
    }
    async getSuscriptionData(organizationId) {
        const organization = await OrganizationModel.findById(organizationId)
        const organizationStatus = {
            maxCuits: organization.maxCuits,
            paymentRequired: false,
            cuitPrice: getCuitPrice(),
        }
        if(differenceInDays(new Date(), organization.createdAt) < 15 || organization.freeAccount) {
            if (organization.pendingMaxCuits) {
                try {
                    await this.isSuscriptionAuthorized(organization, organizationStatus)
                } catch (err) {
                    // En este período no hace falta el pago: una falla de Mercado Pago no debe impedir el ingreso
                    console.log(err.message)
                }
            }
            return organizationStatus
        }
        if(!organization.suscriptionId) {
            organizationStatus.paymentRequired = true
            return organizationStatus
        }
        organizationStatus.paymentRequired = !await this.isSuscriptionAuthorized(organization, organizationStatus)
        return organizationStatus
    }
}

export default PaymentService