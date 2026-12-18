import { useEffect, useState } from 'react'
import Admin from './Admin.tsx'
import App from './App.tsx'

// "#/admin" shows the admin page; anything else shows the chat page.
function Root() {
  const [hash, setHash] = useState(window.location.hash)
  useEffect(() => {
    const onChange = () => setHash(window.location.hash)
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return hash.startsWith('#/admin') ? <Admin /> : <App />
}

export default Root
