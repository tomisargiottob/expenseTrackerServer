// Como Promise.all con map, pero con un máximo de tareas a la vez
export const mapWithLimit = async (items, limit, task) => {
    const results = new Array(items.length)
    let next = 0
    const work = async () => {
        while (next < items.length) {
            const index = next
            next += 1
            results[index] = await task(items[index], index)
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work))
    return results
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
