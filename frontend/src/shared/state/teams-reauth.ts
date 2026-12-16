import { create } from 'zustand'

interface TeamsReauthState {
  open: boolean
  openSeq: number
  openDialog(): void
  closeDialog(): void
}

export const useTeamsReauthStore = create<TeamsReauthState>((set) => ({
  open: false,
  openSeq: 0,
  openDialog: () => set((s) => ({ open: true, openSeq: s.openSeq + 1 })),
  closeDialog: () => set({ open: false })
}))
