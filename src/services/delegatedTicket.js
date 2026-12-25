import { createHash } from 'crypto'
import errors from 'common-errors'
import delegatedTicketModel from '../models/invoicer/DelegatedTicket'
import { requestAccessTicket } from './afipAccessTicket'

const MINUTE = 60 * 1000
const EXPIRATION_MARGIN = 5 * MINUTE
// El ticket dura 12 horas, pero uno viejo puede no incluir las delegaciones más nuevas
const RENEW_AFTER = 60 * MINUTE

// En algunos entornos los saltos de línea de la variable llegan escritos como \n
const readPem = (value) => (value || '').replace(/\\n/g, '\n').trim()

const getCredentials = () => ({
    certificate: readPem(process.env.ARCA_CERTIFICATE),
    privateKey: readPem(process.env.ARCA_PRIVATE_KEY),
})

export const isDelegationConfigured = () => Object.values(getCredentials()).every(Boolean)

let renewal = null

const renew = async (id, credentials) => {
    const requestedAt = new Date()
    const ticket = { ...await requestAccessTicket(credentials), requestedAt }
    await delegatedTicketModel.updateOne({ _id: id }, ticket, { upsert: true })
    return ticket
}

// approvedAt: cuándo se aceptó la delegación. Un ticket anterior no la incluye
export const getDelegatedTicket = async (approvedAt) => {
    const credentials = getCredentials()
    if (!isDelegationConfigured()) {
        throw new errors.ValidationError('La conexión por delegación no está disponible por el momento.')
    }
    const certificateId = createHash('sha256').update(credentials.certificate).digest('hex').slice(0, 12)
    const id = `${process.env.AFIP_ENVIRONMENT === 'testing' ? 'testing' : 'production'}-${certificateId}`

    const saved = await delegatedTicketModel.findOne({ _id: id })
    const isUsable = saved && saved.expirationTime - Date.now() > EXPIRATION_MARGIN && saved.requestedAt >= approvedAt
    if (isUsable && Date.now() - saved.requestedAt < RENEW_AFTER) return saved

    try {
        // Los pedidos simultáneos comparten la renovación: ARCA rechaza pedir dos tickets seguidos
        renewal = renewal || renew(id, credentials).finally(() => { renewal = null })
        return await renewal
    } catch (err) {
        console.error(`No se pudo renovar el ticket de ARCA: ${err.message}`)
        if (isUsable) return saved
        throw new Error('No pudimos conectarnos con ARCA. Volvé a intentarlo en unos minutos.')
    }
}
