import mongoose from 'mongoose'

const tiendanubeStoreSchema = new mongoose.Schema({
    // Único: una tienda pertenece a un solo CUIT, para que una venta no se facture dos veces
    storeId: {
        type: String,
        required: true,
        unique: true,
    },
    name: {
        type: String,
        required: true,
    },
    cuit: {
        type: String,
        required: true,
        ref: 'Cuits'
    },
    organization: {
        type: String,
        required: true,
        ref: 'Organization'
    },
    accessToken: {
        type: String,
        required: true,
        select: false,
    },
}, {timestamps: true})

const tiendanubeStoreModel = mongoose.model('TiendanubeStores', tiendanubeStoreSchema)

export default tiendanubeStoreModel
