/**
 * The demos' world worker: what `threejs-city/worker` serves (`threejs-biomes` jobs, network regions, land use) plus
 * the scatter sandbox's tiles (`threejs-scatter` jobs with its vegetation rules).
 */
import { biomesJobs, serveJobs, setLandUseFactory, type JobPort } from 'threejs-biomes'
import { cityJobs, landUseFactory } from 'threejs-city'
import { scatterJobs } from 'threejs-scatter'
import { VEG_RULES } from '../scatter/shared/veg-rules'

setLandUseFactory(landUseFactory)
serveJobs({ ...biomesJobs, ...cityJobs, ...scatterJobs(VEG_RULES) }, self as unknown as JobPort)
