import errors from 'common-errors'
import SalesService from '../../services/sales/salesService'
import { ChannelError } from '../../services/sales/channelRequest'

const ALLOWED_DAYS = [7, 30, 90]
const MAX_DRAFTS = 50

// common-errors antepone "Not Found:" al mensaje. entity_name es el texto original
export const getMessage = (err) => (err instanceof errors.NotFoundError ? err.entity_name : err.message)

export const handle = (action, fallbackMessage) => async (req, res) => {
    try {
        await action(req, res)
    } catch (err) {
        if (err instanceof errors.NotFoundError) return res.status(404).json({ message: getMessage(err) })
        if (err instanceof errors.ValidationError) return res.status(400).json({ message: err.message })
        // 502 y no el código original: un 401 del canal no es una sesión vencida de Facturama
        if (err instanceof ChannelError) {
            return res.status([400, 503].includes(err.status) ? err.status : 502).json({ message: err.message })
        }
        console.error(err.message)
        return res.status(500).json({ message: fallbackMessage })
    }
}

class SalesController {
    static getIntegrations = handle(async (req, res) => {
        res.status(200).json(await SalesService.getIntegrations(req.params.id, res.locals.user.organization))
    }, 'No se pudieron obtener las integraciones')

    static getAuthorization = handle(async (req, res) => {
        const url = await SalesService.getAuthorizationUrl(req.params.channel, req.params.id, res.locals.user)
        res.status(200).json({ url })
    }, 'No se pudo iniciar la conexión')

    static connectAccount = handle(async (req, res) => {
        const account = await SalesService.connect(req.params.channel, req.params.id, res.locals.user, req.body)
        res.status(200).json(account)
    }, 'No se pudo conectar la cuenta')

    static updateAccount = handle(async (req, res) => {
        const { id, channel, accountId } = req.params
        await SalesService.updateAccount(channel, id, res.locals.user.organization, accountId, req.body)
        res.status(200).json({ message: 'Cuenta actualizada' })
    }, 'No se pudo actualizar la cuenta')

    static disconnectAccount = handle(async (req, res) => {
        const { id, channel, accountId } = req.params
        await SalesService.disconnect(channel, id, res.locals.user.organization, accountId)
        res.status(200).json({ message: 'Cuenta desconectada' })
    }, 'No se pudo desconectar la cuenta')

    static getSales = handle(async (req, res) => {
        const days = Number(req.query.days || 30)
        if (!ALLOWED_DAYS.includes(days)) throw new errors.ValidationError('Elegí un período de 7, 30 o 90 días')
        res.status(200).json(await SalesService.listSales(req.params.id, res.locals.user.organization, days))
    }, 'No se pudieron obtener las ventas')

    static getDrafts = handle(async (req, res) => {
        const { sales } = req.body
        if (!Array.isArray(sales) || sales.length > MAX_DRAFTS) {
            throw new errors.ValidationError(`Pedí los datos de hasta ${MAX_DRAFTS} ventas por vez`)
        }
        const keys = sales.map((sale) => ({
            channel: String(sale?.channel), accountId: String(sale?.accountId), orderId: String(sale?.orderId),
        }))
        res.status(200).json(await SalesService.getDrafts(req.params.id, res.locals.user.organization, keys))
    }, 'No se pudieron obtener los datos de las ventas')

    static async invoiceSale(req, res) {
        // El motivo que devuelve AFIP llega como un error común y el usuario lo tiene que ver, igual que en createInvoice
        const { id, channel, accountId, orderId } = req.params
        try {
            await SalesService.invoiceSale(id, res.locals.user.organization, { channel, accountId, orderId })
            res.status(200).json({ message: 'Factura creada con éxito' })
        } catch (err) {
            res.status(err instanceof errors.NotFoundError ? 404 : 400).json({ message: getMessage(err) })
        }
    }
}

export default SalesController
