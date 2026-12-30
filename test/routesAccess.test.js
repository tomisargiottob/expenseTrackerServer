import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'

process.env.JWT_SECRET_KEY = 'secret'
process.env.JWT_TOKEN_EXPIRATION = '1h'
process.env.MERCADOPAGO_ACCESS_TOKEN = 'test'

const { default: router } = await import('../src/routes/organizationRoute')
const { default: usersRouter } = await import('../src/routes/usersRoute')
const { default: Util } = await import('../src/utils/auth')
const { default: userModel } = await import('../src/models/User')
const { default: organizationModel } = await import('../src/models/Organization')
const { default: transactionModel } = await import('../src/models/Transaction')
const { default: categoryModel } = await import('../src/models/Category')
const { default: accountModel } = await import('../src/models/Account')
const { default: accountTypeModel } = await import('../src/models/AccountType')

const OWN = '64b000000000000000000001'
const OTHER = '64b000000000000000000002'
const ID = '64b000000000000000000003'

userModel.findOne = async () => ({ _id: 'user', organization: OWN })
organizationModel.findById = async (id) => ({ _id: id })

const app = express()
app.use(express.json())
app.use('/api/users', usersRouter)
app.use('/api', router)
const server = http.createServer(app)
await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
server.unref()

const token = new Util().generateJwtToken({ id: 'user' })

const send = (method, path, { authorization, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({
        port: server.address().port, host: '127.0.0.1', method, path: `/api${path}`, agent: false,
        headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: authorization }) },
    }, (res) => {
        let text = ''
        res.on('data', (chunk) => { text += chunk })
        res.on('end', () => resolve({ status: res.statusCode, text }))
    })
    req.on('error', reject)
    req.end(body && JSON.stringify(body))
})

const routes = router.stack
    .filter(({ route }) => route)
    .flatMap(({ route }) => Object.keys(route.methods).map((method) => ({ method: method.toUpperCase(), path: route.path })))
const getPath = (path, organization) => path.replace(':organizationId', organization).replace(/:\w+/g, ID)

test('every organization route needs a session of that organization', async () => {
    assert.ok(routes.length > 30)
    for (const { method, path } of routes) {
        assert.equal((await send(method, getPath(path, OWN))).status, 401, `${method} ${path} without a session`)
        const other = await send(method, getPath(path, OTHER), { authorization: token })
        assert.equal(other.status, 401, `${method} ${path} from another organization`)
    }
})

test('issuing an invoice needs an active subscription, reading them does not', async () => {
    const { findById } = organizationModel
    organizationModel.findById = async (id) => ({ _id: id, createdAt: new Date('2020-01-01') })
    try {
        const issuing = routes.filter(({ method, path }) => method === 'POST' && /\/(invoices|invoiceBatches|invoice|approval)$/.test(path))
        assert.equal(issuing.length, 4)
        for (const { method, path } of issuing) {
            assert.equal((await send(method, getPath(path, OWN), { authorization: token })).status, 402, path)
        }
        const read = router.stack.find(({ route }) => route?.methods.get && route.path.endsWith('/invoices')).route
        assert.equal(read.stack.some(({ name }) => name === 'requireSubscription'), false)
    } finally {
        organizationModel.findById = findById
    }
})

test('an invalid session answers 401 when loading the user', async () => {
    assert.equal((await send('GET', '/users')).status, 401)
    assert.equal((await send('GET', '/users', { authorization: 'invalid' })).status, 401)
})

test('the owner reads its categories', async () => {
    categoryModel.find = async (filter) => [filter]
    const res = await send('GET', `/organizations/${OWN}/categories`, { authorization: token })
    assert.equal(res.status, 200)
    assert.deepEqual(JSON.parse(res.text), [{ organization: OWN }])
})

test('a transaction is created in the organization of the session', async () => {
    let saved
    transactionModel.prototype.save = async function save() { saved = this }
    const res = await send('POST', `/organizations/${OWN}/transactions`, { authorization: token, body: { organization: OTHER } })
    assert.equal(res.status, 200)
    assert.equal(String(saved.organization), OWN)
})

for (const [path, model] of [
    ['transactions', transactionModel], ['categories', categoryModel], ['accounts', accountModel], ['accountTypes', accountTypeModel],
]) {
    test(`an update of ${path} does not move data to another organization`, async () => {
        let args
        model.findOneAndUpdate = async (...received) => { args = received }
        const body = { name: 'Nuevo', organization: OTHER }
        const res = await send('PUT', `/organizations/${OWN}/${path}/${ID}`, { authorization: token, body })
        assert.equal(res.status, 200)
        assert.deepEqual(args, [{ _id: ID, organization: OWN }, { $set: { name: 'Nuevo', organization: OWN } }])
    })
}
