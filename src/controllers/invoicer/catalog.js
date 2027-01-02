import CatalogService from '../../services/catalogService'
import { handle } from './sales'

const createCatalogController = (type, name) => ({
    getAll: handle(async (req, res) => {
        res.status(200).json(await CatalogService.all(type, res.locals.user.organization, req.params.id))
    }, `No se pudieron obtener los ${name}s`),

    create: handle(async (req, res) => {
        res.status(200).json(await CatalogService.create(type, res.locals.user.organization, req.params.id, req.body))
    }, `No se pudo guardar el ${name}`),

    update: handle(async (req, res) => {
        const { id, itemId } = req.params
        res.status(200).json(await CatalogService.update(type, res.locals.user.organization, id, itemId, req.body))
    }, `No se pudo guardar el ${name}`),

    remove: handle(async (req, res) => {
        const { id, itemId } = req.params
        await CatalogService.remove(type, res.locals.user.organization, id, itemId)
        res.status(204).end()
    }, `No se pudo eliminar el ${name}`),
})

export const CustomerController = createCatalogController('customers', 'cliente')
export const ProductController = createCatalogController('products', 'producto')
