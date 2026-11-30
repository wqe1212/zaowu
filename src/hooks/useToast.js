import { useState, useCallback, useEffect } from 'react';

export function useToast() {
  const [toast, setToast] = useState({ type: '', text: '' });
  const [lastToast, setLastToast] = useState({ type: 'info', text: '' });

  const showToast = useCallback((text, type = 'info') => {
    if (!text) return;
    const next = { text, type: type || 'info' };
    setToast(next);
    setLastToast(next);
  }, []);

  useEffect(() => {
    if (!toast.text) return undefined;
    const t = setTimeout(() => setToast({ type: '', text: '' }), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  return { toast, lastToast, showToast };
}
