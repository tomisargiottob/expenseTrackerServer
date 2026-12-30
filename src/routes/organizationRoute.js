import express from 'express';
import TransactionController from '../controllers/transactions'
import CategoriesController from '../controllers/categories';
import AccountsController from '../controllers/accounts';
import AccountTypesController from '../controllers/accountTypes';
import AFIPController from '../controllers/invoicer/AFIPController';
import CuitController from '../controllers/invoicer/cuit';
import getUser from '../middlewares/authMiddleware';
import requireSubscription from '../middlewares/subscriptionMiddleware';
import InvoiceController from '../controllers/invoicer/invoices';
import InvoiceBatchController from '../controllers/invoicer/invoiceBatches';
import RecurringInvoiceController from '../controllers/invoicer/recurringInvoices';
import BalanceController from '../controllers/invoicer/balance';
import OverviewController from '../controllers/invoicer/overview';
import PurchaseVatController from '../controllers/invoicer/purchaseVat';
import PaymentController from '../controllers/payments';
import SalesController from '../controllers/invoicer/sales';
import { CustomerController, ProductController } from '../controllers/invoicer/catalog';

const router = express.Router();
const paymentController = new PaymentController()

// Transactions
router.post("/organizations/:organizationId/transactions", getUser, TransactionController.createTransaction);
router.put("/organizations/:organizationId/transactions/:id", getUser, TransactionController.updateTransaction);
router.delete("/organizations/:organizationId/transactions/:id", getUser, TransactionController.removeTransaction);
router.get("/organizations/:organizationId/transactions/", getUser, TransactionController.getTransactions );

// Categories

router.post('/organizations/:organizationId/categories', getUser, CategoriesController.createCategory);
router.delete('/organizations/:organizationId/categories/:id', getUser, CategoriesController.removeCategory);
router.put('/organizations/:organizationId/categories/:id', getUser, CategoriesController.updateCategory);
router.get('/organizations/:organizationId/categories', getUser, CategoriesController.getCategories);

// Accounts

router.post('/organizations/:organizationId/accounts', getUser, AccountsController.createAccount);
router.delete('/organizations/:organizationId/accounts/:id', getUser, AccountsController.removeAccount);
router.put('/organizations/:organizationId/accounts/:id', getUser, AccountsController.updateAccount);
router.get('/organizations/:organizationId/accounts', getUser, AccountsController.getAccounts);

// accountTypes

router.post('/organizations/:organizationId/accountTypes', getUser, AccountTypesController.createAccountType);
router.delete('/organizations/:organizationId/accountTypes/:id', getUser, AccountTypesController.removeAccountType);
router.put('/organizations/:organizationId/accountTypes/:id', getUser, AccountTypesController.updateAccountType);
router.get('/organizations/:organizationId/accountTypes', getUser, AccountTypesController.getAccountTypes);

// Invoicer
router.post('/organizations/:organizationId/cuits',getUser, CuitController.addCuit)
router.get('/organizations/:organizationId/cuits',getUser, CuitController.getAllCuits)

// El estado de todos los CUIT de la cuenta
router.get('/organizations/:organizationId/overview',getUser, OverviewController.getOverview)

router.post('/organizations/:organizationId/suscription', getUser, paymentController.createPayment.bind(paymentController))
router.delete('/organizations/:organizationId/suscription', getUser, paymentController.pauseSuscription.bind(paymentController))


router.get('/organizations/:organizationId/cuits/:id',getUser, CuitController.getCuit)
router.put('/organizations/:organizationId/cuits/:id',getUser, CuitController.updateCuit)
router.delete('/organizations/:organizationId/cuits/:id',getUser, CuitController.removeCuit)

router.get('/organizations/:organizationId/cuits/:id/invoiceDesign',getUser, CuitController.getInvoiceDesign)
router.put('/organizations/:organizationId/cuits/:id/invoiceDesign',getUser, CuitController.updateInvoiceDesign)
router.post('/organizations/:organizationId/cuits/:id/invoiceDesign/preview',getUser, CuitController.previewInvoiceDesign)

router.put('/organizations/:organizationId/cuits/:id/monotributoCategory',getUser, CuitController.updateMonotributoCategory)
router.put('/organizations/:organizationId/cuits/:id/monotributoAlerts',getUser, CuitController.updateMonotributoAlerts)
router.post('/organizations/:organizationId/cuits/:id/delegation',getUser, CuitController.requestDelegation)
router.get('/organizations/:organizationId/cuits/:id/login',getUser, AFIPController.getCMSToken)

router.post('/organizations/:organizationId/cuits/:id/invoices',getUser, requireSubscription, InvoiceController.createInvoice)
router.get('/organizations/:organizationId/cuits/:id/invoices',getUser, InvoiceController.getInvoices)
router.post('/organizations/:organizationId/cuits/:id/invoices/:invoiceId/verification',getUser, InvoiceController.verifyInvoice)
router.get('/organizations/:organizationId/cuits/:id/invoices/:invoiceId/pdf',getUser, InvoiceController.getInvoicePdf)
router.post('/organizations/:organizationId/cuits/:id/invoices/:invoiceId/email',getUser, InvoiceController.sendInvoiceEmail)

// Muchas facturas juntas: se emiten en segundo plano y se consulta el avance
router.post('/organizations/:organizationId/cuits/:id/invoiceBatches',getUser, requireSubscription, InvoiceBatchController.create)
router.get('/organizations/:organizationId/cuits/:id/invoiceBatches/current',getUser, InvoiceBatchController.getCurrent)
router.post('/organizations/:organizationId/cuits/:id/invoiceBatches/:batchId/stop',getUser, InvoiceBatchController.stop)
router.post('/organizations/:organizationId/cuits/:id/invoiceBatches/:batchId/dismissal',getUser, InvoiceBatchController.dismiss)

// Facturas que se repiten. Los "runs" son las de cada fecha, que se emiten solas o esperan la aprobación del usuario
router.get('/organizations/:organizationId/cuits/:id/recurringInvoices',getUser, RecurringInvoiceController.getAll)
router.post('/organizations/:organizationId/cuits/:id/recurringInvoices',getUser, RecurringInvoiceController.create)
router.put('/organizations/:organizationId/cuits/:id/recurringInvoices/:recurringId',getUser, RecurringInvoiceController.update)
router.patch('/organizations/:organizationId/cuits/:id/recurringInvoices/:recurringId',getUser, RecurringInvoiceController.setActive)
router.delete('/organizations/:organizationId/cuits/:id/recurringInvoices/:recurringId',getUser, RecurringInvoiceController.remove)
router.post('/organizations/:organizationId/cuits/:id/recurringInvoiceRuns/approval',getUser, requireSubscription, RecurringInvoiceController.approve)
router.put('/organizations/:organizationId/cuits/:id/recurringInvoiceRuns/:runId',getUser, RecurringInvoiceController.updateRun)
router.post('/organizations/:organizationId/cuits/:id/recurringInvoiceRuns/:runId/dismissal',getUser, RecurringInvoiceController.discardRun)

// Clientes y productos de cada CUIT
router.get('/organizations/:organizationId/cuits/:id/customers',getUser, CustomerController.getAll)
router.post('/organizations/:organizationId/cuits/:id/customers',getUser, CustomerController.create)
router.put('/organizations/:organizationId/cuits/:id/customers/:itemId',getUser, CustomerController.update)
router.delete('/organizations/:organizationId/cuits/:id/customers/:itemId',getUser, CustomerController.remove)
router.get('/organizations/:organizationId/cuits/:id/products',getUser, ProductController.getAll)
router.post('/organizations/:organizationId/cuits/:id/products',getUser, ProductController.create)
router.put('/organizations/:organizationId/cuits/:id/products/:itemId',getUser, ProductController.update)
router.delete('/organizations/:organizationId/cuits/:id/products/:itemId',getUser, ProductController.remove)

// Canales de venta (Tiendanube, Mercado Libre, Mercado Pago)
router.get('/organizations/:organizationId/cuits/:id/integrations',getUser, SalesController.getIntegrations)
router.get('/organizations/:organizationId/cuits/:id/integrations/:channel/authorization',getUser, SalesController.getAuthorization)
router.post('/organizations/:organizationId/cuits/:id/integrations/:channel/accounts',getUser, SalesController.connectAccount)
router.patch('/organizations/:organizationId/cuits/:id/integrations/:channel/accounts/:accountId',getUser, SalesController.updateAccount)
router.delete('/organizations/:organizationId/cuits/:id/integrations/:channel/accounts/:accountId',getUser, SalesController.disconnectAccount)
router.get('/organizations/:organizationId/cuits/:id/sales',getUser, SalesController.getSales)
router.post('/organizations/:organizationId/cuits/:id/sales/drafts',getUser, SalesController.getDrafts)
router.post('/organizations/:organizationId/cuits/:id/sales/:channel/:accountId/:orderId/invoice',getUser, requireSubscription, SalesController.invoiceSale)

router.get('/organizations/:organizationId/cuits/:id/balances',getUser, BalanceController.getAllBalances)
router.post('/organizations/:organizationId/cuits/:id/balances',getUser, BalanceController.batchBalanceCreate)


// El IVA de las compras de un mes (yyyy-MM), para estimar el saldo en la visión global
router.put('/organizations/:organizationId/cuits/:id/purchaseVat/:period',getUser, PurchaseVatController.update)

router.get('/organizations/:organizationId/cuits/:id/invoiceNumber',getUser, AFIPController.getNextInvoiceNumber)




export default router;
