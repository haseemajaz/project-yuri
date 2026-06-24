import { create } from 'zustand'

export interface ModalState {
  isOpen: boolean;
  title: string;
  content: string;
  type: 'text' | 'code' | 'markdown';
}

interface UIStore {
  modal: ModalState;
  openModal: (title: string, content: string, type: ModalState['type']) => void;
  closeModal: () => void;
}

export const useUIStore = create<UIStore>((set) => ({
  modal: { isOpen: false, title: '', content: '', type: 'text' },
  openModal: (title, content, type) => set({ modal: { isOpen: true, title, content, type } }),
  closeModal: () => set((s) => ({ modal: { ...s.modal, isOpen: false } }))
}))
