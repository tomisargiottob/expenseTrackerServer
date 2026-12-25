import express from 'express'
import TiendanubeWebhookController, { verifySignature } from '../controllers/invoicer/tiendanubeWebhooks'

const router = express.Router()

router.use(verifySignature)
router.post('/app-uninstalled', TiendanubeWebhookController.removeStore)
router.post('/store-redact', TiendanubeWebhookController.removeStore)
router.post('/customers-redact', TiendanubeWebhookController.redactCustomer)
router.post('/customers-data-request', TiendanubeWebhookController.sendCustomerData)

export default router
