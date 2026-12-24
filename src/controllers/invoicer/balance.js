import BalanceService from '../../services/balanceService.js';
import errors from 'common-errors'
import CuitService from '../../services/cuitService';

class BalanceController {
    static async batchBalanceCreate(req, res) {
        try {
            const { balances } = req.body;
            const { id } = req.params
            const existentCuit = await CuitService.one(res.locals.user.organization, id)
            if(!existentCuit) {
                throw errors.NotFoundError('Cuit no registrado en la organización')
            }
            await BalanceService.batchCreation(balances, id)
            return res.status(200).json({message: 'Balance agregado correctamente'})
        } catch (err) {
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: err.message})
            }
            if(err instanceof errors.AlreadyInUseError) {
                return res.status(400).json({message: err.message})
            }
            console.log(err)
            return res.status(500).json({message: 'No se pudo agregar el balance al cuit'})
        }
    }
    static async getAllBalances(req, res) {
        try {
            const { id } = req.params
            const existentCuit = await CuitService.one(res.locals.user.organization, id)
            if(!existentCuit) {
                throw errors.NotFoundError('Cuit no registrado en la organización')
            }
            const balances = await BalanceService.getCurrentYearBalances(id)
            return res.status(200).json(balances)
        } catch (err) {
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: err.message})
            }
            console.log(err)
            return res.status(500).json({message: 'No se pudo obtener el balance del cuit'})
        }
    }
}

export default BalanceController