import express from 'express';
import TransactionController from '../controllers/transactions'
import OrganizationController from '../controllers/organizations';
import CategoriesController from '../controllers/categories';
import AccountsController from '../controllers/accounts';
import AccountTypesController from '../controllers/accountTypes';
import AFIPController from '../controllers/invoicer/AFIPController';
import CuitController from '../controllers/invoicer/cuit';
import getUser from '../middlewares/authMiddleware';
import InvoiceController from '../controllers/invoicer/invoices';
import BalanceController from '../controllers/invoicer/balance';
import PaymentController from '../controllers/payments';
import SalesController from '../controllers/invoicer/sales';

const router = express.Router();
const paymentController = new PaymentController()

router.post('/organizations/:id/users', OrganizationController.addUser);

// Transactions
router.post("/organizations/:organizationId/transactions", TransactionController.createTransaction);
router.put("/organizations/:organizationId/transactions/:id", TransactionController.updateTransaction);
router.delete("/organizations/:organizationId/transactions/:id", TransactionController.removeTransaction);
router.get("/organizations/:organizationId/transactions/", TransactionController.getTransactions );

// Categories

router.post('/organizations/:organizationId/categories', CategoriesController.createCategory);
router.delete('/organizations/:organizationId/categories/:id', CategoriesController.removeCategory);
router.put('/organizations/:organizationId/categories/:id', CategoriesController.updateCategory);
router.get('/organizations/:organizationId/categories', CategoriesController.getCategories);

// Accounts

router.post('/organizations/:organizationId/accounts', AccountsController.createAccount);
router.delete('/organizations/:organizationId/accounts/:id', AccountsController.removeAccount);
router.put('/organizations/:organizationId/accounts/:id', AccountsController.updateAccount);
router.get('/organizations/:organizationId/accounts', AccountsController.getAccounts);

// accountTypes

router.post('/organizations/:organizationId/accountTypes', AccountTypesController.createAccountType);
router.delete('/organizations/:organizationId/accountTypes/:id', AccountTypesController.removeAccountType);
router.put('/organizations/:organizationId/accountTypes/:id', AccountTypesController.updateAccountType);
router.get('/organizations/:organizationId/accountTypes', AccountTypesController.getAccountTypes);

// Invoicer
router.post('/organizations/:organizationId/cuits',getUser, CuitController.addCuit)
router.get('/organizations/:organizationId/cuits',getUser, CuitController.getAllCuits)

router.post('/organizations/:organizationId/suscription', getUser, paymentController.createPayment.bind(paymentController))
router.delete('/organizations/:organizationId/suscription', getUser, paymentController.pauseSuscription.bind(paymentController))


router.get('/organizations/:organizationId/cuits/:id',getUser, CuitController.getCuit)
router.delete('/organizations/:organizationId/cuits/:id',getUser, CuitController.removeCuit)

router.get('/organizations/:organizationId/cuits/:id/invoiceDesign',getUser, CuitController.getInvoiceDesign)
router.put('/organizations/:organizationId/cuits/:id/invoiceDesign',getUser, CuitController.updateInvoiceDesign)
router.post('/organizations/:organizationId/cuits/:id/invoiceDesign/preview',getUser, CuitController.previewInvoiceDesign)

router.get('/organizations/:organizationId/cuits/:id/login',getUser, AFIPController.getCMSToken)

router.post('/organizations/:organizationId/cuits/:id/invoices',getUser, InvoiceController.createInvoice)
router.get('/organizations/:organizationId/cuits/:id/invoices',getUser, InvoiceController.getInvoices)
router.post('/organizations/:organizationId/cuits/:id/invoices/:invoiceId/verification',getUser, InvoiceController.verifyInvoice)
router.get('/organizations/:organizationId/cuits/:id/invoices/:invoiceId/pdf',getUser, InvoiceController.getInvoicePdf)
router.post('/organizations/:organizationId/cuits/:id/invoices/:invoiceId/email',getUser, InvoiceController.sendInvoiceEmail)

// Canales de venta (Tiendanube, Mercado Libre)
router.get('/organizations/:organizationId/cuits/:id/integrations',getUser, SalesController.getIntegrations)
router.get('/organizations/:organizationId/cuits/:id/integrations/:channel/authorization',getUser, SalesController.getAuthorization)
router.post('/organizations/:organizationId/cuits/:id/integrations/:channel/accounts',getUser, SalesController.connectAccount)
router.delete('/organizations/:organizationId/cuits/:id/integrations/:channel/accounts/:accountId',getUser, SalesController.disconnectAccount)
router.get('/organizations/:organizationId/cuits/:id/sales',getUser, SalesController.getSales)
router.post('/organizations/:organizationId/cuits/:id/sales/drafts',getUser, SalesController.getDrafts)
router.post('/organizations/:organizationId/cuits/:id/sales/:channel/:accountId/:orderId/invoice',getUser, SalesController.invoiceSale)

router.get('/organizations/:organizationId/cuits/:id/balances',getUser, BalanceController.getAllBalances)
router.post('/organizations/:organizationId/cuits/:id/balances',getUser, BalanceController.batchBalanceCreate)


router.post('/organizations/:organizationId/cuits/:id/batchInvoice',getUser, InvoiceController.createBatchInvoice)
router.get('/organizations/:organizationId/cuits/:id/invoiceNumber',getUser, AFIPController.getNextInvoiceNumber)




export default router;
