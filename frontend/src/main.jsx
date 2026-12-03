import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ReceiptPage from './ReceiptPage.jsx'

const path = window.location.pathname.replace(/\/$/, '')
const isProductsPage = path === '' || path === '/produk'
const isReceiptPage = isProductsPage || path === '/nota-baru'

if (isReceiptPage) document.title = (isProductsPage ? 'Produk dan Stok' : 'Buat Nota') + ' | Toko Indo Telur'
if (isReceiptPage && import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(import.meta.env.BASE_URL + 'service-worker.js').catch((error) => {
    console.warn('Halaman belum bisa disiapkan untuk penggunaan offline.', error)
  })
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {isReceiptPage ? <ReceiptPage initialView={isProductsPage ? 'products' : 'new'} /> : <App />}
  </StrictMode>,
)
