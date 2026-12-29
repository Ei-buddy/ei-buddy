import { startErrorCapture } from '@/lib/error-capture'
import { startUsageDelivery } from '@/lib/usage-events'

/* O Next roda este arquivo antes de a pagina ficar interativa — NR-403. */
startErrorCapture()
startUsageDelivery()
