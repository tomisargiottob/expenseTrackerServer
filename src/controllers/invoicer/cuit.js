import organizationModel from '../../models/Organization';
import CuitService from '../../services/cuitService';
import { isDelegationConfigured } from '../../services/delegatedTicket';
import errors from 'common-errors'

class CuitController {
    static async addCuit(req, res) {
        try {
            const {
                cuit,
                address,
                fullname,
                initAct,
                registerType,
                salePoint,
                certificate,
                privateKey,
                staticVat,
                vat,
            } = req.body;
            // Sin certificado propio, el CUIT se conecta por delegación
            const delegated = !certificate && !privateKey
            if(!delegated && !(certificate && privateKey)) {
                return res.status(400).json({message: 'Adjuntá el certificado y la clave privada'})
            }
            if(delegated && !/^\d{11}$/.test(String(cuit).replace(/-/g, ''))) {
                return res.status(400).json({message: 'Ingresá un CUIT o CUIL válido (XX-XXXXXXXX-X)'})
            }
            if(delegated && !isDelegationConfigured()) {
                return res.status(503).json({message: 'La conexión por delegación no está disponible por el momento'})
            }
            const cuits = await CuitService.count(res.locals.user.organization)
            const organization = await organizationModel.findById(res.locals.user.organization)
            if(cuits + 1 > organization.maxCuits && !organization.freeAccount) {
                return res.status(400).json({message:'Se ha alcanzado el numero maximo de cuits del plan'})
            }
            await CuitService.create({
                cuit,
                address,
                fullname,
                organization: res.locals.user.organization,
                initAct,
                registerType,
                salePoint,
                delegated,
                certificate,
                privateKey,
                staticVat,
                vat,
            })
            return res.status(200).json({message: 'Cuit agregado correctamente'})
        } catch (err) {
            console.log(err)
            if(err instanceof errors.AlreadyInUseError) {
                return res.status(400).json({message: err.message})
            }
            return res.status(500).json({message: 'No se pudo agregar el cuit'})
        }
    }
    static async getAllCuits(req, res) {
        try {
            const cuits = await CuitService.all({organization: res.locals.user.organization})
            return res.status(200).json(cuits)
        } catch (err) {
            console.log(err)
            return res.status(500).json({message: 'No se pudieron obtener los cuits'})
        }
    }
    static async getCuit(req,res) {
        try {
            const {id} = req.params
            const cuit = await CuitService.one(res.locals.user.organization, id)
            return res.status(200).json(cuit)
        } catch (err) {
            console.log(err)
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: err.message })
            }
            return res.status(500).json({message: 'No se pudo buscar el cuit'})
        }
    }
    static async removeCuit(req,res) {
        try {
            const {id} = req.params
            await CuitService.delete(res.locals.user.organization, id)
            return res.status(204).json({message: 'Cuit eliminado correctamente'})
        } catch (err) {
            console.log(err)
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: err.message })
            }
            return res.status(500).json({message: 'No se pudo eliminar el cuit'})
        }
    }
}

export default CuitController