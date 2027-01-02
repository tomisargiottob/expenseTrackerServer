import mongoose from 'mongoose'
import { invoiceOrigins } from '../../constants/invoiceOrigins'

// Los datos del CUIT al emitir el comprobante. Ver utils/issuer.js
const issuerSchema = new mongoose.Schema({
    fullname: String,
    address: String,
    registerType: String,
    salePoint: String,
    initAct: Date,
    vat: Number,
}, { _id: false })

const invoiceSchema = new mongoose.Schema({ 
    number : {
        type : Number,
        required : true
    },
    date:{
        type : Date,
        required : true
    },
    startDate:{
        type : Date,
    },
    endDate:{
        type : Date,
    },
    invoiceType : {
        type : String,
        required : true
    },
    cuit: {
        type: String,
        required: true,          
        ref: 'Cuits' 
    },
    // Los comprobantes viejos no lo tienen hasta que se edita su CUIT
    issuer: {
        type: issuerSchema,
        required: false,
    },
    destinatary: {
        type: String,
        required: true,     
    },
    destinataryDocumentType: {
        type: String,
        required: true,       
    },
    destinataryDocument: {
        type: String,
        required: true,       
    },
    destinataryAddress: {
        type: String,
        required: false,       
    },
    destinataryVatCondition: {
        type: Number,
        required: false,
    },
    items: [{
        description: {
            type: String,
            required: true,
        },
        units: {
            type: Number,
            required: true, 
        },
        iva: {
            type: String,
            required: true,
        },
        unitValue: {
            type: Number,
            required: true,
        },
    }],
    status: {
        type: String,
        required: true,
    },
    reason: {
        type: String,
    },
    cae: {
        type: Number,
    },
    caeExpirationDate: {
        type: String,
    },
    // Número de la factura que acredita una nota de crédito
    asociatedInvoice: {
        type: Number,
        required: false,
    },
    // Punto de venta de esa factura. Si falta, es el mismo de la nota de crédito
    asociatedSalePoint: {
        type: String,
        required: false,
    },
    // Último correo al que se envió el comprobante y cuándo
    mailTo: {
        type: String,
    },
    mailSentAt: {
        type: Date,
    },
    // Lo que agregó el usuario a esta factura. Se conserva al descargarla o reenviarla
    footerNote: {
        type: String,
    },
    mailMessage: {
        type: String,
    },
    version: {
        type: String
    },
    // Cómo se hizo. Falta en las anteriores a este dato que no salieron de una venta
    origin: {
        type: String,
        enum: invoiceOrigins,
    },
    // Venta de la que salió la factura. En Mercado Libre, orderId es el carrito si la compra tiene uno
    saleOrder: {
        type: new mongoose.Schema({ channel: String, accountId: String, orderId: String, number: Number }, { _id: false }),
        required: false,
    },
    // Impide facturar dos veces la misma venta. Se quita si AFIP rechaza la factura
    saleKey: {
        type: String,
        index: { unique: true, sparse: true },
    },
    // Cobros de Mercado Pago de la venta. Impide facturar el mismo cobro desde dos canales, por ejemplo Tiendanube y
    // Mercado Pago. Se quita junto con saleKey. Sin cobros no se guarda: el índice tomaría como repetidas las listas vacías
    paymentKeys: {
        type: [String],
        default: undefined,
        index: { unique: true, sparse: true },
    },
}, {timestamps: true})

invoiceSchema.index({'saleOrder.orderId': 1}, {sparse: true})
// Listado y búsqueda de las facturas de un CUIT, de la más nueva a la más vieja
invoiceSchema.index({cuit: 1, createdAt: -1})
// Comprobantes del mes y pendientes de cada CUIT. Ver services/overviewService.js
invoiceSchema.index({cuit: 1, status: 1, date: 1})

const invoiceModel = mongoose.model('Invoices' , invoiceSchema)

export default invoiceModel