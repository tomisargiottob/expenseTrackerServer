import mongoose from 'mongoose'

const organizationSchema = new mongoose.Schema({
  name: { type: String, required: true },
  suscriptionId: {
    type: String,
    required: false,
  },
  // Último estado que informó Mercado Pago, para no depender de que responda
  suscriptionStatus: {
    type: String,
    required: false,
  },
  suscriptionCheckedAt: {
    type: Date,
    required: false,
  },
  // Correo de la cuenta de Mercado Pago que paga. Puede no ser el de la cuenta de Facturama
  suscriptionEmail: {
    type: String,
    required: false,
  },
  // El último día en que se avisó por correo que hay facturas para aprobar. Ver services/recurringInvoiceScheduler.js
  approvalNoticeSentOn: {
    type: Date,
    required: false,
  },
  maxCuits: {
    type: Number,
    required: true,
  },
  // Cantidad elegida que todavía no se habilitó porque falta autorizar el pago
  pendingMaxCuits: {
    type: Number,
    required: false,
  },
  freeAccount: {
    type: Boolean,
    required: true,
  }
}, {
  timestamps: true
});

const organizationModel = mongoose.model("Organizations", organizationSchema);

export default organizationModel;
