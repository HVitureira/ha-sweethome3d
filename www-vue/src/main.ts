import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { router } from './router'
import App from './App.vue'
import './styles/ai-tokens.css'
import { prefetchEntities } from './services/haApiService'
import { ensureParentSidebarIcon } from './utils/ensureSidebarIcon'

createApp(App).use(createPinia()).use(router).mount('#vue-app')

// Ensure the parent HA sidebar icon module loads even on cold reloads directly to /hasweethome3d
ensureParentSidebarIcon()

// Eagerly fetch HA entities so the selector dropdown is instant
prefetchEntities()
