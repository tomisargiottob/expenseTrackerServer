import errors from 'common-errors'
import CuitService from '../../services/cuitService'
import PurchaseVatService, { parsePurchaseVat } from '../../services/purchaseVatService'
import { handle } from './sales'

class PurchaseVatController {
    static update = handle(async (req, res) => {
        const { id, period } = req.params
        const { amount, source } = req.body
        const purchases = parsePurchaseVat({ period, amount, source })
        const { registerType } = await CuitService.one(res.locals.user.organization, id)
        if (registerType !== 'RESPONSABLE_INSCRIPTO') {
            throw new errors.ValidationError('Solo los responsables inscriptos tienen IVA de compras')
        }
        res.status(200).json(await PurchaseVatService.save(id, purchases))
    }, 'No se pudieron guardar las compras')
}

export default PurchaseVatController
