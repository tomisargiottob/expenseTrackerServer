import errors from 'common-errors'
import TiendanubeService from '../../services/tiendanube/tiendanubeService'
import { TiendanubeError } from '../../services/tiendanube/client'

const ALLOWED_DAYS = [7, 30, 90]

// common-errors antepone "Not Found:" al mensaje. entity_name es el texto original
export const getMessage = (err) => (err instanceof errors.NotFoundError ? err.entity_name : err.message)

const handle = (action, fallbackMessage) => async (req, res) => {
    try {
        await action(req, res)
    } catch (err) {
        if (err instanceof errors.NotFoundError) return res.status(404).json({ message: getMessage(err) })
        if (err instanceof errors.ValidationError) return res.status(400).json({ message: err.message })
        // 502 y no el código original: un 401 de Tiendanube no es una sesión vencida de Facturama
        if (err instanceof TiendanubeError) {
            return res.status([400, 503].includes(err.status) ? err.status : 502).json({ message: err.message })
        }
        console.error(err.message)
        return res.status(500).json({ message: fallbackMessage })
    }
}

class TiendanubeController {
    static getAuthorization = handle(async (req, res) => {
        const url = await TiendanubeService.getAuthorizationUrl(req.params.id, res.locals.user)
        res.status(200).json({ url })
    }, 'No se pudo iniciar la conexión con Tiendanube')

    static connectStore = handle(async (req, res) => {
        const store = await TiendanubeService.connect(req.params.id, res.locals.user, req.body)
        res.status(200).json(store)
    }, 'No se pudo conectar la tienda')

    static disconnectStore = handle(async (req, res) => {
        const { id, storeId } = req.params
        await TiendanubeService.disconnect(id, res.locals.user.organization, storeId)
        res.status(200).json({ message: 'Tienda desconectada' })
    }, 'No se pudo desconectar la tienda')

    static getSales = handle(async (req, res) => {
        const days = Number(req.query.days || 30)
        if (!ALLOWED_DAYS.includes(days)) throw new errors.ValidationError('Elegí un período de 7, 30 o 90 días')
        res.status(200).json(await TiendanubeService.listSales(req.params.id, res.locals.user.organization, days))
    }, 'No se pudieron obtener las ventas')

    static async invoiceSale(req, res) {
        // El motivo que devuelve AFIP llega como un error común y el usuario lo tiene que ver, igual que en createInvoice
        const { id, storeId, orderId } = req.params
        try {
            await TiendanubeService.invoiceSale(id, res.locals.user.organization, storeId, orderId)
            res.status(200).json({ message: 'Factura creada con éxito' })
        } catch (err) {
            res.status(err instanceof errors.NotFoundError ? 404 : 400).json({ message: getMessage(err) })
        }
    }
}

export default TiendanubeController
