import organizationModel from '../../models/Organization';
import CuitService from '../../services/cuitService';
import { isDelegationConfigured } from '../../services/delegatedTicket';
import errors from 'common-errors'
import { createSamplePdf, parseInvoiceDesign } from '../../services/invoiceDesign';
import { getMessage } from './sales';
import { monotributoCategories } from '../../constants/AFIP';
import { parseAlerts } from '../../services/monotributoAlertService';
import { vatRates } from '../../utils/invoiceTotals';
import { parsePhone } from '../../utils/phone';

const isValidCuit = (cuit) => /^\d{11}$/.test(String(cuit).replace(/-/g, ''))

const registerTypes = ['MONOTRIBUTO', 'RESPONSABLE_INSCRIPTO']

const parseText = (value, message) => {
    const text = typeof value === 'string' ? value.trim() : ''
    if(!text) throw new errors.ValidationError(message)
    return text
}

// Solo lo que se puede editar: el resto de lo que llegue, incluido el CUIT, se descarta.
// Las reglas se repiten en el frontend (components/CuitForm)
const parseCuitData = ({fullname, address, registerType, salePoint, initAct, vat, monotributoCategory, phone}) => {
    if(!registerTypes.includes(registerType)) throw new errors.ValidationError('Elegí el tipo de registro')
    if(typeof salePoint !== 'string' || !/^\d{5}$/.test(salePoint)) {
        throw new errors.ValidationError('El punto de venta debe tener 5 dígitos')
    }
    if(typeof initAct !== 'string' || Number.isNaN(Date.parse(initAct))) {
        throw new errors.ValidationError('Ingresá la fecha de inicio de actividades')
    }
    if(!Object.values(vatRates).includes(vat)) {
        throw new errors.ValidationError('Elegí un porcentaje de IVA permitido por AFIP')
    }
    // Es opcional: con null se borra y, si no llega, queda la que tenía
    const hasCategory = registerType === 'MONOTRIBUTO' && monotributoCategory !== undefined
    if(hasCategory && monotributoCategory !== null && !monotributoCategories.includes(monotributoCategory)) {
        throw new errors.ValidationError('Elegí una categoría de Monotributo válida')
    }
    return {
        fullname: parseText(fullname, 'Ingresá el nombre completo'),
        address: parseText(address, 'Ingresá la dirección comercial'),
        registerType,
        salePoint,
        initAct: new Date(initAct),
        vat,
        ...(hasCategory && {monotributoCategory}),
        // Igual que la categoría
        ...(phone !== undefined && {phone: parsePhone(phone)}),
    }
}

const sendDesignError = (res, err, fallbackMessage) => {
    if(err instanceof errors.NotFoundError) {
        return res.status(404).json({message: getMessage(err)})
    }
    if(err instanceof errors.ValidationError) {
        return res.status(400).json({message: err.message})
    }
    console.error(err)
    return res.status(500).json({message: fallbackMessage})
}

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
                monotributoCategory,
                phone,
            } = req.body;
            // Sin certificado propio, el CUIT se conecta por delegación
            const delegated = !certificate && !privateKey
            if(!delegated && !(certificate && privateKey)) {
                return res.status(400).json({message: 'Adjuntá el certificado y la clave privada'})
            }
            if(delegated && !isValidCuit(cuit)) {
                return res.status(400).json({message: 'Ingresá un CUIT o CUIL válido (XX-XXXXXXXX-X)'})
            }
            const isMonotributo = registerType === 'MONOTRIBUTO'
            if(isMonotributo && monotributoCategory && !monotributoCategories.includes(monotributoCategory)) {
                return res.status(400).json({message: 'Elegí una categoría de Monotributo válida'})
            }
            const parsedPhone = parsePhone(phone ?? null) ?? undefined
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
                monotributoCategory: (isMonotributo && monotributoCategory) || undefined,
                phone: parsedPhone,
            })
            return res.status(200).json({message: 'Cuit agregado correctamente'})
        } catch (err) {
            if(err instanceof errors.ValidationError) {
                return res.status(400).json({message: err.message})
            }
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
    static async updateCuit(req, res) {
        try {
            const cuitData = parseCuitData(req.body)
            return res.status(200).json(await CuitService.update(res.locals.user.organization, req.params.id, cuitData))
        } catch (err) {
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: getMessage(err)})
            }
            if(err instanceof errors.ValidationError) {
                return res.status(400).json({message: err.message})
            }
            console.error(err.message)
            return res.status(500).json({message: 'No se pudieron guardar los datos del CUIT'})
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
    // Con null se borra la categoría
    static async updateMonotributoCategory(req, res) {
        try {
            const {organization} = res.locals.user
            const {id} = req.params
            const {monotributoCategory} = req.body
            if(monotributoCategory !== null && !monotributoCategories.includes(monotributoCategory)) {
                return res.status(400).json({message: 'Elegí una categoría de Monotributo válida'})
            }
            const {registerType} = await CuitService.one(organization, id)
            if(registerType !== 'MONOTRIBUTO') {
                return res.status(400).json({message: 'Solo los monotributistas tienen categoría'})
            }
            return res.status(200).json(await CuitService.updateMonotributoCategory(organization, id, monotributoCategory))
        } catch (err) {
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: getMessage(err)})
            }
            console.error(err.message)
            return res.status(500).json({message: 'No se pudo guardar la categoría'})
        }
    }
    // Con una lista vacía se desactivan
    static async updateMonotributoAlerts(req, res) {
        try {
            const {organization} = res.locals.user
            const {id} = req.params
            const alerts = parseAlerts(req.body.monotributoAlerts)
            const {registerType} = await CuitService.one(organization, id)
            if(registerType !== 'MONOTRIBUTO') {
                return res.status(400).json({message: 'Solo los monotributistas tienen alertas de facturación'})
            }
            return res.status(200).json(await CuitService.updateMonotributoAlerts(organization, id, alerts))
        } catch (err) {
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: getMessage(err)})
            }
            if(err instanceof errors.ValidationError) {
                return res.status(400).json({message: err.message})
            }
            console.error(err.message)
            return res.status(500).json({message: 'No se pudieron guardar las alertas'})
        }
    }
    static async requestDelegation(req, res) {
        try {
            const {organization} = res.locals.user
            const {id} = req.params
            if(!isDelegationConfigured()) {
                return res.status(503).json({message: 'La conexión por delegación no está disponible por el momento'})
            }
            const {cuit} = await CuitService.one(organization, id)
            if(!isValidCuit(cuit)) {
                return res.status(400).json({message: 'El número de este CUIT no es válido. Escribinos por WhatsApp para corregirlo'})
            }
            return res.status(200).json(await CuitService.requestDelegation(organization, id))
        } catch (err) {
            if(err instanceof errors.NotFoundError) {
                return res.status(404).json({message: getMessage(err)})
            }
            console.error(err.message)
            return res.status(500).json({message: 'No se pudo pedir el cambio a delegación'})
        }
    }
    static async getInvoiceDesign(req, res) {
        try {
            return res.status(200).json(await CuitService.getInvoiceDesign(res.locals.user.organization, req.params.id))
        } catch (err) {
            return sendDesignError(res, err, 'No se pudo cargar el diseño de factura')
        }
    }
    static async updateInvoiceDesign(req, res) {
        try {
            const {organization} = res.locals.user
            const design = parseInvoiceDesign(req.body)
            // Si el logo no se puede dibujar, falla acá y no en cada factura que se descargue o envíe
            await createSamplePdf(await CuitService.one(organization, req.params.id), design)
            await CuitService.updateInvoiceDesign(organization, req.params.id, design)
            return res.status(200).json(design)
        } catch (err) {
            return sendDesignError(res, err, 'No se pudo guardar el diseño de factura')
        }
    }
    static async previewInvoiceDesign(req, res) {
        try {
            const design = parseInvoiceDesign(req.body)
            const pdf = await createSamplePdf(await CuitService.one(res.locals.user.organization, req.params.id), design)
            return res.type('pdf').send(pdf)
        } catch (err) {
            return sendDesignError(res, err, 'No se pudo generar el ejemplo')
        }
    }
}

export default CuitController