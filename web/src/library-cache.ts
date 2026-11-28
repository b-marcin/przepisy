import { createStore } from 'idb-keyval'

export const database = createStore('przepisy', 'library')
export const blobKey = (sha: string) => 'blob:' + sha
