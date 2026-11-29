// Preview iframe bootstrap. A separate Vite entry (apps/crm/preview.html)
// so the preview document is a thin leaf — no router, no Pinia, no auth
// store. BlockRenderer from @torny/content-blocks is the only real
// dependency.

import { createApp } from 'vue'
import PreviewApp from './PreviewApp.vue'

createApp(PreviewApp).mount('#preview-root')
