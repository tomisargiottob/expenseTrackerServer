const pending = new Map()

// Las tareas con la misma clave se ejecutan de a una, en el orden en que llegaron. Vale para este proceso
const withLock = async (key, task) => {
    const previous = pending.get(key) ?? Promise.resolve()
    const result = previous.then(task)
    const settled = result.catch(() => {})
    pending.set(key, settled)
    try {
        return await result
    } finally {
        if (pending.get(key) === settled) pending.delete(key)
    }
}

// AFIP exige números consecutivos: entre pedir el número y emitir no se puede emitir otra factura del mismo CUIT
export const withCuitLock = (cuitId, task) => withLock(`cuit:${cuitId}`, task)
