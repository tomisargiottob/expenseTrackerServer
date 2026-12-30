import OverviewService from '../../services/overviewService'

class OverviewController {
    static async getOverview(req, res) {
        try {
            return res.status(200).json(await OverviewService.getOverview(res.locals.user.organization))
        } catch (err) {
            console.error(err.message)
            return res.status(500).json({ message: 'No se pudo cargar la visión global' })
        }
    }
}

export default OverviewController
