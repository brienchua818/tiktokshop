import { createContext, useContext } from 'react'

/**
 * Whether the signed-in person is an admin, for screens deep in the tree that
 * show an admin-only button (Change factory on a listing's factory chip).
 *
 * A convenience only: the backend refuses every admin action for anyone else
 * (403), so a stale or wrong value here hides or shows a button and nothing
 * more.
 */
export const AdminContext = createContext(false)

export function useIsAdmin(): boolean {
  return useContext(AdminContext)
}
