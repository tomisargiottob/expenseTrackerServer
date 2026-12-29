import Cuit from '../models/invoicer/Cuit';
import errors from 'common-errors'
import Invoice from "../models/invoicer/Invoice";
import Balance from '../models/invoicer/Balance';
import SalesAccount from '../models/invoicer/SalesAccount';
import Customer from '../models/invoicer/Customer';
import Product from '../models/invoicer/Product';
import { getIssuer } from '../utils/issuer';
class CuitService {
    static async one(organization, _id) {
        const cuit = await Cuit.findOne({organization, _id}).select({certificate: 0, privateKey: 0})
        if(!cuit) {
            throw new errors.NotFoundError('Cuit no registrado para el usuario')
        }
        return {...cuit.toJSON(), id: cuit._id}
    }
    static async all(where) {
        const cuits = await Cuit.find(where).select({certificate: 0, privateKey: 0})
        const parsedCuits = cuits.map((cuit) => {
            return {...cuit.toJSON(), id: cuit._id}
        })
        return parsedCuits
    }
    static async getInvoiceDesign(organization, _id) {
        const cuit = await Cuit.findOne({organization, _id}).select('invoiceDesign')
        if(!cuit) {
            throw new errors.NotFoundError('Cuit no registrado para el usuario')
        }
        return cuit.toJSON().invoiceDesign || {}
    }
    static async updateInvoiceDesign(organization, _id, invoiceDesign) {
        const { matchedCount } = await Cuit.updateOne({organization, _id}, {invoiceDesign})
        if(!matchedCount) {
            throw new errors.NotFoundError('Cuit no registrado para el usuario')
        }
    }
    static async updateMonotributoCategory(organization, _id, monotributoCategory) {
        const { matchedCount } = await Cuit.updateOne({organization, _id}, {monotributoCategory})
        if(!matchedCount) {
            throw new errors.NotFoundError('Cuit no registrado para el usuario')
        }
        return this.one(organization, _id)
    }
    static async update(organization, _id, cuitData) {
        const current = await this.one(organization, _id)
        // Antes de cambiar el CUIT: si se corta en el medio, los comprobantes ya emitidos conservan sus datos
        await Invoice.updateMany({cuit: String(_id), issuer: {$exists: false}}, {issuer: getIssuer(current)})
        await Cuit.updateOne({organization, _id}, {
            $set: cuitData,
            ...(cuitData.registerType !== 'MONOTRIBUTO' && {$unset: {monotributoCategory: 1}}),
        })
        return this.one(organization, _id)
    }
    // Solo registra el pedido: el CUIT sigue con su certificado hasta que se aprueba. Ver scripts/approveDelegation.js
    static async requestDelegation(organization, _id) {
        await Cuit.updateOne({organization, _id, delegated: {$ne: true}, delegationRequestedAt: null}, {delegationRequestedAt: new Date()})
        return this.one(organization, _id)
    }
    static async create(cuitData) {
        const existentCuit = await Cuit.find({organization: cuitData.organization, cuit: cuitData.cuit})
        if(existentCuit.length) {
            throw new errors.AlreadyInUseError('El cuit ya existe')
        }
        await Cuit.create(cuitData)
    }
    static async count(organizationid) {
        const existentCuits = await Cuit.count({organization: organizationid})
        return existentCuits
    }
    static async delete(organizationid, id) {
        const cuit = await Cuit.count({organization: organizationid, _id: id})
        if(!cuit) {
            throw new errors.NotFoundError('Cuit no registrado para el usuario')
        }
        await Invoice.deleteMany({cuit: id})
        await Balance.deleteMany({cuit: id})
        await SalesAccount.deleteMany({cuit: id})
        await Customer.deleteMany({cuit: id})
        await Product.deleteMany({cuit: id})
        await Cuit.findOneAndRemove({organization: organizationid, _id: id})
    }
}

export default CuitService