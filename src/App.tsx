import React, { useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Search, ArrowRight, ArrowLeft, AlertCircle, CheckCircle2, Clock, Database, Upload, LogIn, LogOut, Loader2, Plus, Settings, X, Filter, Trash2, Edit2, AlertTriangle, ArrowDownAZ, ArrowUpZA, ArrowUpDown, MessageSquare, CalendarDays, CheckSquare, Square, MoreHorizontal, ChevronDown, MoreVertical, Undo2, BarChart3, Download, TrendingUp, Award, Calendar, PieChart, List, LayoutGrid, Table2, LayoutDashboard, Mail, Sun, Moon, History, Zap, FileWarning, ChevronRight, UserPlus, Barcode, Paperclip, FileText } from 'lucide-react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { auth, db } from './firebase';
import { signInWithPopup, GoogleAuthProvider, onAuthStateChanged, signOut, User } from 'firebase/auth';
import { collection, doc, onSnapshot, setDoc, deleteDoc, writeBatch, getDoc, getDocs, addDoc, query, where, orderBy, updateDoc, limit } from 'firebase/firestore';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, LineChart, Line, ComposedChart, PieChart as RechartsPieChart, Pie, Cell } from 'recharts';
import { GoogleGenAI, Type } from "@google/genai";
import * as XLSX from 'xlsx';
import { DragDropContext, Droppable, Draggable, DropResult } from '@hello-pangea/dnd';
import { motion, AnimatePresence } from 'motion/react';

// --- Utility ---
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: any;
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  alert(`Erro de banco de dados: ${errInfo.error}`);
}

// --- Types ---
type Status = 'AGUARDANDO' | 'PRONTA' | 'EM_FALTA' | 'PROXIMA_SEMANA';
type Tab = 'PRODUCAO' | 'CONFERENCIA' | 'SEPARACAO';

type HistoryAction = {
  type: 'RESTORE' | 'REMOVE';
  items: Product[];
};

type Notification = {
  id: string;
  title: string;
  message: string;
};

interface Product {
  id: string; // Firestore Doc ID
  ref: string; // Product REF
  description: string;
  status: Status;
  obs: string;
  createdAt?: number;
  isNew?: boolean;
  movedToProntaAt?: number;
  location?: string;
  barcode?: string;
  attachment?: {
    name: string;
    type: string;
    content?: string;
  };
}

interface DBUser {
  id: string;
  name: string;
  role: string;
  password?: string;
  terminalId?: string;
  createdAt: number;
}

const COLUMNS: { id: Status; title: string; color: string; bgColor: string; icon: React.ElementType }[] = [
  { id: 'AGUARDANDO', title: 'Aguardando Produção', color: 'text-amber-600', bgColor: 'bg-amber-50 border-amber-200', icon: Clock },
  { id: 'PRONTA', title: 'Cartela Pronta', color: 'text-emerald-600', bgColor: 'bg-emerald-50 border-emerald-200', icon: CheckCircle2 },
  { id: 'EM_FALTA', title: 'Em Falta', color: 'text-rose-600', bgColor: 'bg-rose-50 border-rose-200', icon: AlertCircle },
  { id: 'PROXIMA_SEMANA', title: 'Próxima Semana', color: 'text-slate-700', bgColor: 'bg-slate-100 border-slate-300', icon: CalendarDays },
];

const addAuditLog = (
  batch: any,
  action: 'CREATED' | 'MOVED' | 'UPDATED' | 'DELETED',
  product: { id: string; ref: string },
  details?: { fromStatus?: string; toStatus?: string; details?: string },
  terminalId?: string
) => {
  if (!auth.currentUser) return;
  const logRef = doc(collection(db, 'audit_logs'));
  batch.set(logRef, {
    kanbanItemId: product.id,
    ref: product.ref,
    action,
    userId: auth.currentUser.uid,
    userEmail: auth.currentUser.email || '',
    terminalId: terminalId || 'N/A',
    timestamp: Date.now(),
    ...details
  });
};

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [searchQueries, setSearchQueries] = useState<Record<Tab, string>>({ PRODUCAO: '', CONFERENCIA: '', SEPARACAO: '' });
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isDbModalOpen, setIsDbModalOpen] = useState(false);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [isStatsModalOpen, setIsStatsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>('CONFERENCIA'); // Start on Conference for safety
  const [isProductionUnlocked, setIsProductionUnlocked] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [sortConfig, setSortConfig] = useState<Record<Status, 'asc' | 'desc' | null>>({ AGUARDANDO: null, PRONTA: null, EM_FALTA: null, PROXIMA_SEMANA: null });
  const [dateFilters, setDateFilters] = useState<Record<Status, string>>({ AGUARDANDO: '', PRONTA: '', EM_FALTA: '', PROXIMA_SEMANA: '' });
  const [selectedProducts, setSelectedProducts] = useState<Set<string>>(new Set());
  const [nextWeekDate, setNextWeekDate] = useState('');
  const [history, setHistory] = useState<HistoryAction[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [dbUsers, setDbUsers] = useState<DBUser[]>([]);
  const [dbLocationsMap, setDbLocationsMap] = useState<Record<string, string>>({});
  const [compactModes, setCompactModes] = useState<Record<Tab, boolean>>({ PRODUCAO: false, CONFERENCIA: false, SEPARACAO: false });
  const [darkModes, setDarkModes] = useState<Record<Tab, boolean>>(() => {
    const saved = localStorage.getItem('coral_darkModes');
    return saved ? JSON.parse(saved) : { PRODUCAO: false, CONFERENCIA: false, SEPARACAO: false };
  });

  useEffect(() => {
    localStorage.setItem('coral_darkModes', JSON.stringify(darkModes));
  }, [darkModes]);

  const prevProductsRef = useRef<Product[]>([]);
  const isInitialLoadRef = useRef(true);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    isDanger?: boolean;
    confirmText?: string;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} });
  const [prontaPrompt, setProntaPrompt] = useState<{
    isOpen: boolean;
    items: Product[];
  }>({ isOpen: false, items: [] });
  const [prontaQuantities, setProntaQuantities] = useState<Record<string, number>>({});
  const [terminalId, setTerminalId] = useState<string>(() => sessionStorage.getItem('coral_operator_name') || '');
  const [showTerminalModal, setShowTerminalModal] = useState(false);
  const [terminalInput, setTerminalInput] = useState('');
  const [operatorPassword, setOperatorPassword] = useState('');
  const [isPasswordIncorrect, setIsPasswordIncorrect] = useState(false);

  useEffect(() => {
    if (isAuthReady && user && !terminalId) {
      setShowTerminalModal(true);
    }
  }, [isAuthReady, user, terminalId]);

  const handleSetTerminal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (terminalInput.trim()) {
      const selectedUser = dbUsers.find(u => u.name === terminalInput);
      
      if (selectedUser) {
        if (selectedUser.password) {
          // If user has a password set, verify it
          if (operatorPassword !== selectedUser.password) {
            setIsPasswordIncorrect(true);
            return;
          }
        } else {
          // First time access, save the new password to Firestore
          try {
            await setDoc(doc(db, 'users_db', selectedUser.id), { password: operatorPassword }, { merge: true });
          } catch (error) {
            console.error("Failed to set initial password:", error);
            // We ignore error to not block UI, rules might be restrictive but we just updated them to allow password modification.
          }
        }
      }

      sessionStorage.setItem('coral_operator_name', terminalInput.trim());
      setTerminalId(terminalInput.trim());
      setShowTerminalModal(false);
      setIsPasswordIncorrect(false);
      setOperatorPassword('');
    }
  };
  const handleUndo = () => {
    setHistory(prev => {
      if (prev.length === 0) return prev;
      const newHistory = [...prev];
      const lastAction = newHistory.pop();
      
      if (lastAction) {
        const batch = writeBatch(db);
        if (lastAction.type === 'RESTORE') {
          lastAction.items.forEach(item => {
            batch.set(doc(db, 'kanban_board', item.id), {
              ref: item.ref,
              description: item.description,
              status: item.status,
              obs: item.obs,
              createdAt: item.createdAt || Date.now(),
              isNew: item.isNew ?? false
            });
            addAuditLog(batch, 'CREATED', item, { details: 'Restored via Undo' }, terminalId);
          });
        } else if (lastAction.type === 'REMOVE') {
          lastAction.items.forEach(item => {
            batch.delete(doc(db, 'kanban_board', item.id));
            addAuditLog(batch, 'DELETED', item, { details: 'Deleted via Undo' }, terminalId);
          });
        }
        batch.commit().catch(e => console.error(e));
      }
      return newHistory;
    });
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        if (document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
          e.preventDefault();
          handleUndo();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleTabChange = (tab: Tab) => {
    if (tab === 'PRODUCAO' && !isProductionUnlocked) {
      setShowPasswordModal(true);
    } else {
      setActiveTab(tab);
    }
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (passwordInput === '2503') {
      setIsProductionUnlocked(true);
      setActiveTab('PRODUCAO');
      setShowPasswordModal(false);
      setPasswordInput('');
    } else {
      alert('Senha incorreta!');
      setPasswordInput('');
    }
  };

  const toggleSort = (status: Status) => {
    setSortConfig(prev => ({
      ...prev,
      [status]: prev[status] === 'asc' ? 'desc' : prev[status] === 'desc' ? null : 'asc'
    }));
  };

  // Auth Listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setIsAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  // Listen to Users DB
  useEffect(() => {
    if (!isAuthReady || !user) return;
    const unsubscribe = onSnapshot(collection(db, 'users_db'), (snapshot) => {
      const users: DBUser[] = [];
      snapshot.forEach(doc => users.push({ id: doc.id, ...doc.data() } as DBUser));
      setDbUsers(users);
    });
    return () => unsubscribe();
  }, [isAuthReady, user]);

  // Listen to Locations DB
  useEffect(() => {
    if (!isAuthReady || !user) return;
    const unsubscribe = onSnapshot(collection(db, 'locations_db'), (snapshot) => {
      const locMap: Record<string, string> = {};
      snapshot.forEach(doc => {
        const data = doc.data();
        if (data.location) {
          locMap[doc.id] = data.location;
        }
      });
      setDbLocationsMap(locMap);
    });
    return () => unsubscribe();
  }, [isAuthReady, user]);

  // Data Listener
  useEffect(() => {
    if (!isAuthReady || !user) {
      setProducts([]);
      return;
    }

    const unsubscribe = onSnapshot(
      collection(db, 'kanban_board'),
      (snapshot) => {
        const loadedProducts: Product[] = [];
        snapshot.forEach((doc) => {
          const data = doc.data();
          loadedProducts.push({
            id: doc.id,
            ref: data.ref || doc.id, // Fallback for old data
            description: data.description,
            status: data.status as Status,
            obs: data.obs || '',
            createdAt: data.createdAt,
            isNew: data.isNew,
            movedToProntaAt: data.movedToProntaAt
          });
        });
        setProducts(loadedProducts);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'kanban_board');
      }
    );

    return () => unsubscribe();
  }, [isAuthReady, user]);

  // Alert Sound Function
  const playAlertSound = () => {
    try {
      const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioContext) return;
      const ctx = new AudioContext();

      const playNote = (freq: number, startTime: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0, startTime);
        gain.gain.linearRampToValueAtTime(0.5, startTime + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.01, startTime + 0.5);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startTime);
        osc.stop(startTime + 0.5);
      };

      // Double chime (G5 then C6)
      playNote(783.99, ctx.currentTime);
      playNote(1046.50, ctx.currentTime + 0.15);
    } catch (e) {
      console.error("Audio error", e);
    }
  };

  // Notification Effect
  useEffect(() => {
    if (isInitialLoadRef.current) {
      if (products.length > 0) {
        isInitialLoadRef.current = false;
        prevProductsRef.current = products;
      }
      return;
    }

    if (activeTab === 'CONFERENCIA') {
      const newReadyProducts = products.filter(p =>
        p.status === 'PRONTA' &&
        !prevProductsRef.current.find(prev => prev.id === p.id && prev.status === 'PRONTA')
      );

      if (newReadyProducts.length > 0) {
        playAlertSound();
        
        const newNotifs = newReadyProducts.map(p => ({
          id: Date.now().toString() + Math.random(),
          title: 'Item Liberado!',
          message: `${p.ref} - ${p.description}`
        }));

        setNotifications(prev => [...prev, ...newNotifs]);

        // Auto-remove notifications
        newNotifs.forEach(n => {
          setTimeout(() => {
            setNotifications(prev => prev.filter(notif => notif.id !== n.id));
          }, 6000); // 6 seconds
        });
      }
    }

    prevProductsRef.current = products;
  }, [products, activeTab]);

  const handleLogin = async () => {
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      console.error("Login failed", error);
    }
  };

  const handleLogout = async () => {
    await signOut(auth);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/);
      
      let count = 0;
      let batches = [];
      let currentBatch = writeBatch(db);
      let opCount = 0;
      
      for (const line of lines) {
        if (!line.trim()) continue;
        
        let parts = line.includes('\t') ? line.split('\t') : line.split(/\s{2,}/);
        if (parts.length < 2 && line.includes(';')) parts = line.split(';');

        if (parts.length >= 2) {
          let ref = parts[0].trim().replace(/^["']|["']$/g, '');
          let desc = parts[1].trim().replace(/^["']|["']$/g, '');
          let unit = '';
          let barcode = '';
          
          if (parts.length === 3) {
             const col3 = parts[2].trim().replace(/^["']|["']$/g, '');
             if (/^\d{8,14}$/.test(col3)) {
               barcode = col3;
             } else {
               unit = col3;
             }
          } else if (parts.length >= 4) {
             unit = parts[2].trim().replace(/^["']|["']$/g, '');
             barcode = parts[3].trim().replace(/^["']|["']$/g, '');
          }
          
          desc = desc.replace(new RegExp(`[;,\t]+$`), '').trim();
          
          if (ref.toLowerCase() === 'ref' || ref === '') continue;
          if (!desc) desc = "Sem descrição";
          if (desc.length >= 500) desc = desc.substring(0, 495) + '...';
          ref = ref.replace(/\//g, '-');

          const docRef = doc(db, 'products_db', ref);
          currentBatch.set(docRef, { description: desc, unit: unit, barcode: barcode });
          opCount++;
          count++;
          
          if (opCount === 490) {
            batches.push(currentBatch.commit());
            currentBatch = writeBatch(db);
            opCount = 0;
          }
        }
      }
      
      if (opCount > 0) {
        batches.push(currentBatch.commit());
      }
      
      await Promise.all(batches);
      alert(`Sucesso! ${count} produtos foram importados para o banco de dados.`);
      setIsDbModalOpen(true);
    } catch (error) {
      console.error("Upload failed", error);
      alert(`Erro: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setIsUploading(false);
      setIsSettingsOpen(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };



  // Derived state for filtered products
  const currentSearchQuery = searchQueries[activeTab];

  // Auto-clear search after 60 seconds of inactivity
  useEffect(() => {
    if (!currentSearchQuery) return;

    const timeoutId = setTimeout(() => {
      setSearchQueries(prev => ({ ...prev, [activeTab]: '' }));
    }, 30000); // 30 seconds

    return () => clearTimeout(timeoutId);
  }, [currentSearchQuery, activeTab]);

  const filteredProducts = useMemo(() => {
    if (!currentSearchQuery) return products;
    const lowerQuery = currentSearchQuery.toLowerCase();
    return products.filter(
      (p) =>
        p.ref.toLowerCase().includes(lowerQuery) ||
        p.description.toLowerCase().includes(lowerQuery) ||
        p.obs.toLowerCase().includes(lowerQuery) ||
        (p.barcode && p.barcode.toLowerCase().includes(lowerQuery))
    );
  }, [products, currentSearchQuery]);

  // Calculate duplicate REFs
  const refCounts = useMemo(() => {
    return products.reduce((acc, p) => {
      acc[p.ref] = (acc[p.ref] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
  }, [products]);

  // Actions
  const toggleSelection = (id: string) => {
    setSelectedProducts(prev => {
      const newSet = new Set(prev);
      if (newSet.has(id)) newSet.delete(id);
      else newSet.add(id);
      return newSet;
    });
  };

  const toggleSelectAll = (status: Status, productsInColumn: Product[]) => {
    setSelectedProducts(prev => {
      const newSet = new Set(prev);
      const allSelected = productsInColumn.every(p => newSet.has(p.id));
      
      if (allSelected) {
        productsInColumn.forEach(p => newSet.delete(p.id));
      } else {
        productsInColumn.forEach(p => newSet.add(p.id));
      }
      return newSet;
    });
  };

  const moveSelectedProducts = async (newStatus: Status) => {
    if (selectedProducts.size === 0) return;
    
    const oldItems = Array.from(selectedProducts)
      .map(id => products.find(p => p.id === id))
      .filter(Boolean) as Product[];

    if (newStatus === 'PRONTA') {
      const initialQs: Record<string, number> = {};
      oldItems.forEach(p => initialQs[p.id] = 1);
      setProntaQuantities(initialQs);
      setProntaPrompt({ isOpen: true, items: oldItems });
      return;
    }

    setHistory(prev => [...prev, { type: 'RESTORE', items: oldItems }]);

    try {
      const batch = writeBatch(db);
      
      // We need to handle async queries for PRONTA -> AGUARDANDO
      const statsToDelete = [];
      if (newStatus === 'AGUARDANDO') {
        for (const product of oldItems) {
          if (product.status === 'PRONTA') {
            const statsRef = collection(db, 'production_stats');
            const q = query(
              statsRef, 
              where('productId', '==', product.id),
              orderBy('movedAt', 'desc'),
              limit(1)
            );
            const snapshot = await getDocs(q);
            if (!snapshot.empty) {
              statsToDelete.push(snapshot.docs[0].ref);
            }
          }
        }
      }

      selectedProducts.forEach(id => {
        const product = products.find(p => p.id === id);
        if (product) {
          const docRef = doc(db, 'kanban_board', id);
          batch.set(docRef, {
            ref: product.ref,
            description: product.description,
            status: newStatus,
            obs: product.obs,
            createdAt: product.createdAt || Date.now(),
            isNew: false
          });
          addAuditLog(batch, 'MOVED', product, { fromStatus: product.status, toStatus: newStatus }, terminalId);
        }
      });

      statsToDelete.forEach(ref => batch.delete(ref));

      await batch.commit();
      setSelectedProducts(new Set());
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `kanban_board/batch`);
    }
  };

  const handleDragEnd = async (result: DropResult) => {
    if (!result.destination) return;

    const { source, destination, draggableId } = result;

    if (source.droppableId === destination.droppableId && source.index === destination.index) {
      return;
    }

    const product = products.find(p => p.id === draggableId);
    if (!product) return;

    const newStatus = destination.droppableId as Status;
    
    if (newStatus !== product.status) {
      await moveProduct(product, newStatus);
    }
  };

  const executeDeleteSelected = async () => {
    const oldItems = Array.from(selectedProducts)
      .map(id => products.find(p => p.id === id))
      .filter(Boolean) as Product[];
    setHistory(prev => [...prev, { type: 'RESTORE', items: oldItems }]);

    try {
      const batch = writeBatch(db);
      selectedProducts.forEach(id => {
        batch.delete(doc(db, 'kanban_board', id));
        const product = products.find(p => p.id === id);
        if (product) {
          addAuditLog(batch, 'DELETED', product, { details: 'Deleted via executeDeleteSelected' }, terminalId);
        }
      });
      await batch.commit();
      setSelectedProducts(new Set());
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `kanban_board/batch`);
    }
  };

  const deleteSelectedProducts = () => {
    if (selectedProducts.size === 0) return;
    
    setConfirmDialog({
      isOpen: true,
      title: 'Excluir Produtos',
      message: `Tem certeza que deseja excluir ${selectedProducts.size} produtos?`,
      isDanger: true,
      confirmText: 'Excluir',
      onConfirm: () => {
        setConfirmDialog({
          isOpen: true,
          title: 'Confirmação Dupla',
          message: `Esta ação é irreversível (embora você possa usar Ctrl+Z). Confirmar exclusão DUPLA?`,
          isDanger: true,
          confirmText: 'Sim, Excluir Definitivamente',
          onConfirm: () => {
            executeDeleteSelected();
            setConfirmDialog(prev => ({ ...prev, isOpen: false }));
          }
        });
      }
    });
  };

  const moveProduct = async (product: Product, newStatus: Status) => {
    if (newStatus === 'PRONTA') {
      setProntaQuantities({ [product.id]: 1 });
      setProntaPrompt({ isOpen: true, items: [product] });
      return;
    }

    setHistory(prev => [...prev, { type: 'RESTORE', items: [product] }]);
    try {
      const batch = writeBatch(db);
      
      // Update kanban board
      batch.set(doc(db, 'kanban_board', product.id), {
        ref: product.ref,
        description: product.description,
        status: newStatus,
        obs: product.obs,
        createdAt: product.createdAt || Date.now(),
        isNew: false
      });
      addAuditLog(batch, 'MOVED', product, { fromStatus: product.status, toStatus: newStatus }, terminalId);

      // If moving from PRONTA to AGUARDANDO, undo the stats
      if (product.status === 'PRONTA' && newStatus === 'AGUARDANDO') {
        const statsRef = collection(db, 'production_stats');
        const q = query(
          statsRef, 
          where('productId', '==', product.id),
          orderBy('movedAt', 'desc'),
          limit(1)
        );
        const snapshot = await getDocs(q);
        if (!snapshot.empty) {
          batch.delete(snapshot.docs[0].ref);
        }
      }

      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `kanban_board/${product.id}`);
    }
  };

  // Professional Shortcuts & Barcode Listener logic
  useEffect(() => {
    let lastKeyTime = 0;
    let barcodeBuffer = '';

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const isInput = document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA';

      // 1. Tab Switching (1, 2, 3)
      if (!isInput) {
        if (e.key === '1') { e.preventDefault(); handleTabChange('PRODUCAO'); }
        if (e.key === '2') { e.preventDefault(); handleTabChange('CONFERENCIA'); }
        if (e.key === '3') { e.preventDefault(); handleTabChange('SEPARACAO'); }
      }

      // 2. Focus Search (Shift + S)
      if (e.shiftKey && e.key.toUpperCase() === 'S') {
        if (!isInput) {
          e.preventDefault();
          const targetInput = window.innerWidth >= 640 ? searchInputRef.current : mobileSearchInputRef.current;
          targetInput?.focus();
          targetInput?.select();
        }
      }

      // 3. Clear Filters (Esc)
      if (e.key === 'Escape') {
        setSearchQueries(prev => ({ ...prev, [activeTab]: '' }));
      }

      // 4. Barcode Scanner Logic
      const currentTime = Date.now();
      const isFast = currentTime - lastKeyTime < 50;
      
      if (!isFast && e.key !== 'Enter') {
        barcodeBuffer = ''; 
      }
      
      if (e.key.length === 1) {
        barcodeBuffer += e.key;
      }

      if (e.key === 'Enter') {
        if (barcodeBuffer.length > 3) {
          const buffer = barcodeBuffer.trim().toUpperCase();
          
          if (activeTab === 'PRODUCAO') {
            // Fetch from database and add to Aguardando
            (async () => {
              try {
                let docData = null;
                let sanitizedRef = buffer.replace(/\//g, '-');
                let dbDoc = await getDoc(doc(db, 'products_db', sanitizedRef));
                
                if (dbDoc.exists()) {
                  docData = dbDoc.data();
                } else {
                  const q = query(collection(db, 'products_db'), where('barcode', '==', buffer));
                  const qs = await getDocs(q);
                  if (!qs.empty) {
                    dbDoc = qs.docs[0];
                    docData = dbDoc.data();
                    sanitizedRef = dbDoc.id;
                  }
                }

                if (docData) {
                  const batch = writeBatch(db);
                  const newDocRef = doc(collection(db, 'kanban_board'));
                  batch.set(newDocRef, {
                    ref: sanitizedRef,
                    description: docData.description,
                    status: 'AGUARDANDO',
                    obs: '',
                    createdAt: Date.now(),
                    isNew: true,
                    location: docData.location || '',
                    barcode: docData.barcode || ''
                  });
                  addAuditLog(batch, 'CREATED', { id: newDocRef.id, ref: sanitizedRef }, { details: 'Created via Barcode Scanner' }, terminalId);
                  await batch.commit();
                }
              } catch (e) {
                console.error("Scanner quick add error:", e);
              }
            })();
            barcodeBuffer = '';
            if (isInput) (document.activeElement as HTMLElement).blur();
          } else {
            const found = products.find(p => 
              p.ref.toUpperCase() === buffer || 
              (p.barcode && p.barcode.toUpperCase() === buffer)
            );
            
            if (found) {
              setSearchQueries(prev => ({ ...prev, [activeTab]: buffer }));
              barcodeBuffer = '';
              if (isInput) (document.activeElement as HTMLElement).blur();
            }
            barcodeBuffer = '';
          }
        }
      }
      lastKeyTime = currentTime;
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [activeTab, products, moveProduct, terminalId]);

  const confirmMoveToPronta = async () => {
    const batch = writeBatch(db);
    const now = Date.now();
    
    setHistory(prev => [...prev, { type: 'RESTORE', items: prontaPrompt.items }]);

    prontaPrompt.items.forEach(product => {
      const qty = prontaQuantities[product.id] || 1;
      
      // Update product
      const docRef = doc(db, 'kanban_board', product.id);
      batch.update(docRef, {
        status: 'PRONTA',
        movedToProntaAt: now,
        isNew: false
      });
      addAuditLog(batch, 'MOVED', product, { fromStatus: product.status, toStatus: 'PRONTA' }, terminalId);

      // Add to stats
      const statRef = doc(collection(db, 'production_stats'));
      const parsedCreatedAt = Number(product.createdAt);
      const leadTimeMs = (!isNaN(parsedCreatedAt) && parsedCreatedAt > 0) ? now - parsedCreatedAt : 0;
      
      const statData: any = {
        productId: product.id,
        ref: product.ref,
        description: product.description,
        quantity: typeof qty === 'number' && !isNaN(qty) && qty > 0 ? qty : 1,
        movedAt: now,
        userId: user?.uid || 'unknown',
        leadTimeMs,
        obs: product.obs || ''
      };
      if (terminalId) {
        statData.terminalId = terminalId;
      }
      
      batch.set(statRef, statData);
    });

    try {
      await batch.commit();
      setProntaPrompt({ isOpen: false, items: [] });
      setSelectedProducts(new Set());
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'kanban_board/batch');
    }
  };

  const updateProduct = async (product: Product, data: Partial<Product>) => {
    try {
      await updateDoc(doc(db, 'kanban_board', product.id), data);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `kanban_board/${product.id}`);
    }
  };

  const updateObs = async (product: Product, newObs: string) => {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'kanban_board', product.id), {
        ref: product.ref,
        description: product.description,
        status: product.status,
        obs: newObs,
        createdAt: product.createdAt || Date.now(),
        isNew: product.isNew ?? false
      });
      addAuditLog(batch, 'UPDATED', product, { details: `Updated obs to: ${newObs}` }, terminalId);
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `kanban_board/${product.id}`);
    }
  };

  const acknowledgeNew = async (product: Product) => {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'kanban_board', product.id), {
        ref: product.ref,
        description: product.description,
        status: product.status,
        obs: product.obs,
        createdAt: product.createdAt || Date.now(),
        isNew: false
      });
      addAuditLog(batch, 'UPDATED', product, { details: 'Acknowledged new item' }, terminalId);
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `kanban_board/${product.id}`);
    }
  };

  const executeRemoveProduct = async (product: Product) => {
    setHistory(prev => [...prev, { type: 'RESTORE', items: [product] }]);
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'kanban_board', product.id));
      addAuditLog(batch, 'DELETED', product, { details: 'Deleted via executeRemoveProduct' }, terminalId);
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `kanban_board/${product.id}`);
    }
  };

  const removeProduct = (product: Product) => {
    setConfirmDialog({
      isOpen: true,
      title: 'Excluir Produto',
      message: `Tem certeza que deseja excluir o produto ${product.ref}?`,
      isDanger: true,
      confirmText: 'Excluir',
      onConfirm: () => {
        executeRemoveProduct(product);
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
      }
    });
  };

  if (!isAuthReady) {
    return <div className="min-h-screen flex items-center justify-center bg-[#f5f5f5]"><Loader2 className="w-8 h-8 animate-spin text-blue-600" /></div>;
  }

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#f5f5f5] text-slate-900 font-sans p-4">
        <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-200 max-w-md w-full text-center">
          <Database className="w-12 h-12 text-blue-600 mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-slate-800 mb-1 uppercase">Kanban de Produção - Distribuidora Coral</h1>
          <p className="text-xs text-slate-400 uppercase font-medium mb-6">Desenvolvido por Rodrigo Esmerio</p>
          <p className="text-slate-500 mb-8">Faça login para acessar o painel de controle e o banco de dados da fábrica.</p>
          <button 
            onClick={handleLogin}
            className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-3 rounded-xl font-medium transition-colors"
          >
            <LogIn className="w-5 h-5" />
            Entrar com Google
          </button>
        </div>
      </div>
    );
  }

  const isDarkMode = darkModes[activeTab];

  return (
    <div className={cn(
      "min-h-screen flex flex-col bg-[#f5f5f5] text-slate-900 font-sans transition-colors duration-300",
      isDarkMode && "dark bg-slate-950 text-slate-100"
    )}>
      {/* Header */}
      <header className={cn(
        "border-b px-4 py-3 flex flex-col md:flex-row md:items-center justify-between sticky top-0 z-10 gap-3 md:gap-0 transition-colors",
        isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
      )}>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <Database className="w-5 h-5 text-blue-600" />
            <div className="flex flex-col">
              <h1 className="text-xl font-black tracking-tighter uppercase italic">Kanban de produção - CORAL</h1>
              <div className="flex items-center gap-2">
                <span className={cn("text-[10px] font-bold px-1.5 py-0.5 rounded-full uppercase transition-colors", isDarkMode ? "bg-slate-800 text-slate-400" : "bg-slate-100 text-slate-500")}>
                  Desenvolvido por Rodrigo Esmerio
                </span>
                {terminalId && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full uppercase bg-blue-900/30 text-blue-400 border border-blue-800/50">
                    Terminal: {terminalId}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className={cn("h-5 w-px hidden md:block", isDarkMode ? "bg-slate-800" : "bg-slate-200")}></div>
          
          {/* Tab Switcher */}
          <nav className={cn(
            "flex items-center p-1 rounded-lg overflow-x-auto hide-scrollbar max-w-full",
            isDarkMode ? "bg-slate-800" : "bg-slate-100"
          )}>
            <button
              onClick={() => handleTabChange('PRODUCAO')}
              className={cn(
                "px-3 py-1.5 text-[11px] font-bold rounded-md transition-all uppercase tracking-tight",
                activeTab === 'PRODUCAO' 
                  ? (isDarkMode ? "bg-slate-700 text-blue-400 shadow-sm" : "bg-white text-blue-600 shadow-sm") 
                  : (isDarkMode ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-700")
              )}
            >
              Produção
            </button>
            <button
              onClick={() => handleTabChange('CONFERENCIA')}
              className={cn(
                "px-3 py-1.5 text-[11px] font-bold rounded-md transition-all uppercase tracking-tight",
                activeTab === 'CONFERENCIA' 
                  ? (isDarkMode ? "bg-slate-700 text-blue-400 shadow-sm" : "bg-white text-blue-600 shadow-sm") 
                  : (isDarkMode ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-700")
              )}
            >
              Conferência
            </button>
            <button
              onClick={() => handleTabChange('SEPARACAO')}
              className={cn(
                "px-3 py-1.5 text-[11px] font-bold rounded-md transition-all uppercase tracking-tight",
                activeTab === 'SEPARACAO' 
                  ? (isDarkMode ? "bg-slate-700 text-blue-400 shadow-sm" : "bg-white text-blue-600 shadow-sm") 
                  : (isDarkMode ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-700")
              )}
            >
              Separação
            </button>
          </nav>

          <div className={cn("h-5 w-px hidden sm:block", isDarkMode ? "bg-slate-800" : "bg-slate-200")}></div>
          
          <button
            onClick={() => setCompactModes(prev => ({ ...prev, [activeTab]: !prev[activeTab] }))}
            className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-bold rounded-lg transition-all uppercase tracking-tight border",
              compactModes[activeTab] 
                ? (isDarkMode ? "bg-blue-900/30 text-blue-400 border-blue-800 shadow-sm" : "bg-blue-50 text-blue-600 border-blue-200 shadow-sm") 
                : (isDarkMode ? "bg-slate-800 text-slate-400 border-slate-700 hover:bg-slate-700" : "bg-white text-slate-500 border-slate-200 hover:bg-slate-50")
            )}
            title={compactModes[activeTab] ? "Mudar para Modo Expandido" : "Mudar para Modo Compacto"}
          >
            {compactModes[activeTab] ? <List className="w-3.5 h-3.5" /> : <LayoutGrid className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{compactModes[activeTab] ? "Compacto" : "Expandido"}</span>
          </button>

          <div className={cn("h-5 w-px hidden sm:block", isDarkMode ? "bg-slate-800" : "bg-slate-200")}></div>

          <button
            onClick={() => setDarkModes(prev => ({ ...prev, [activeTab]: !prev[activeTab] }))}
            className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-bold rounded-lg transition-all uppercase tracking-tight border text-nowrap",
              isDarkMode 
                ? "bg-amber-900/30 text-amber-400 border-amber-800 shadow-sm" 
                : "bg-white text-slate-500 border-slate-200 hover:bg-slate-50"
            )}
            title={isDarkMode ? "Ativar Modo Claro" : "Ativar Modo Escuro"}
          >
            {isDarkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{isDarkMode ? "Ativado" : "Desativado"}</span>
          </button>

          <div className={cn("h-5 w-px hidden sm:block", isDarkMode ? "bg-slate-800" : "bg-slate-200")}></div>
          <div className="relative hidden sm:block overflow-hidden rounded-lg">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Pesquisar (Shift + S)..."
              value={searchQueries[activeTab]}
              onChange={(e) => setSearchQueries(prev => ({ ...prev, [activeTab]: e.target.value }))}
              className={cn(
                "pl-9 pr-8 py-2 border-transparent focus:border-blue-500 focus:ring-2 focus:ring-blue-200 rounded-lg text-sm w-72 transition-all outline-none font-medium placeholder:font-normal",
                isDarkMode ? "bg-slate-800 text-slate-200 focus:bg-slate-700" : "bg-slate-100 text-slate-700 focus:bg-white"
              )}
            />
            {searchQueries[activeTab] && (
              <>
                <button
                  onClick={() => setSearchQueries(prev => ({ ...prev, [activeTab]: '' }))}
                  className={cn(
                    "absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-full transition-colors z-10",
                    isDarkMode ? "text-slate-400 hover:text-slate-200 hover:bg-slate-600" : "text-slate-400 hover:text-slate-600 hover:bg-slate-200"
                  )}
                  title="Limpar pesquisa"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
                <div key={searchQueries[activeTab]} className="absolute bottom-0 left-0 h-0.5 bg-blue-500 animate-shrink" />
              </>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3 relative">
          {history.length > 0 && (
            <button
              onClick={handleUndo}
              className={cn(
                "flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium transition-colors",
                isDarkMode ? "text-slate-400 hover:text-blue-400 hover:bg-blue-900/30" : "text-slate-600 hover:text-blue-600 hover:bg-blue-50"
              )}
              title="Desfazer última ação (Ctrl+Z)"
            >
              <Undo2 className="w-4 h-4" />
              <span className="hidden sm:inline">Desfazer</span>
            </button>
          )}
          <div className={cn("h-5 w-px hidden sm:block", isDarkMode ? "bg-slate-800" : "bg-slate-200")}></div>

          <input 
            type="file" 
            accept=".txt,.csv" 
            className="hidden" 
            ref={fileInputRef}
            onChange={handleFileUpload}
          />
          
          <button 
            onClick={() => setIsSettingsOpen(!isSettingsOpen)}
            className={cn(
              "p-2 rounded-full transition-colors",
              isDarkMode ? "text-slate-400 hover:text-slate-200 hover:bg-slate-800" : "text-slate-500 hover:text-slate-800 hover:bg-slate-100"
            )}
            title="Configurações"
          >
            <Settings className="w-5 h-5" />
          </button>

          {isSettingsOpen && (
            <div className={cn(
              "absolute top-full right-0 mt-2 w-56 rounded-xl shadow-lg border py-2 z-50 transition-colors",
              isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            )}>
              <div className={cn("px-4 py-2 border-b mb-2", isDarkMode ? "border-slate-800" : "border-slate-100")}>
                <p className={cn("text-xs font-semibold uppercase tracking-wider", isDarkMode ? "text-slate-400" : "text-slate-500")}>Configurações</p>
              </div>
              
              <button 
                onClick={() => {
                  setIsSettingsOpen(false);
                  setIsDbModalOpen(true);
                }}
                className={cn(
                  "w-full flex items-center gap-2 px-4 py-2 text-sm transition-colors text-left",
                  isDarkMode ? "text-slate-300 hover:bg-slate-800" : "text-slate-700 hover:bg-slate-50"
                )}
              >
                <Database className="w-4 h-4" />
                <span>Gerenciar Banco de Dados</span>
              </button>

              <button 
                onClick={() => {
                  setIsSettingsOpen(false);
                  setIsStatsModalOpen(true);
                }}
                className={cn(
                  "w-full flex items-center gap-2 px-4 py-2 text-sm transition-colors text-left",
                  isDarkMode ? "text-slate-300 hover:bg-slate-800" : "text-slate-700 hover:bg-slate-50"
                )}
              >
                <BarChart3 className="w-4 h-4" />
                <span>Estatísticas de Produção</span>
              </button>

              <button
                onClick={() => {
                  setIsSettingsOpen(false);
                  setIsBackupModalOpen(true);
                }}
                className={cn(
                  "w-full flex items-center gap-2 px-4 py-2 text-sm transition-colors text-left",
                  isDarkMode ? "text-slate-300 hover:bg-slate-800" : "text-slate-700 hover:bg-slate-50"
                )}
              >
                <History className="w-4 h-4" />
                <span>Backup do Sistema</span>
              </button>

              <div className={cn("h-px my-1", isDarkMode ? "bg-slate-800" : "bg-slate-100")}></div>

              <button 
                onClick={() => {
                  setIsSettingsOpen(false);
                  sessionStorage.removeItem('coral_operator_name');
                  setTerminalId('');
                  setTerminalInput('');
                  setOperatorPassword('');
                  setIsPasswordIncorrect(false);
                  setShowTerminalModal(true);
                }}
                className={cn(
                  "w-full flex items-center gap-2 px-4 py-2 text-sm transition-colors text-left",
                  "text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-900/20"
                )}
              >
                <UserPlus className="w-4 h-4" />
                <span>Trocar Operador</span>
              </button>

              <button 
                onClick={handleLogout}
                className={cn(
                  "w-full flex items-center gap-2 px-4 py-2 text-sm text-rose-600 transition-colors text-left",
                  isDarkMode ? "hover:bg-rose-900/30" : "hover:bg-rose-50"
                )}
              >
                <LogOut className="w-4 h-4" />
                <span>Sair da Conta</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Mobile Search */}
      <div className={cn(
        "p-3 sm:hidden border-b transition-colors",
        isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
      )}>
        <div className="relative overflow-hidden rounded-lg">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            ref={mobileSearchInputRef}
            type="text"
            placeholder="Pesquisar (Shift + S)..."
            value={searchQueries[activeTab]}
            onChange={(e) => setSearchQueries(prev => ({ ...prev, [activeTab]: e.target.value }))}
            className={cn(
              "pl-9 pr-8 py-2 w-full border-transparent focus:border-blue-500 focus:ring-2 focus:ring-blue-200 rounded-lg text-sm transition-all outline-none font-medium placeholder:font-normal",
              isDarkMode ? "bg-slate-800 text-slate-200 focus:bg-slate-700" : "bg-slate-100 text-slate-700 focus:bg-white"
            )}
          />
          {searchQueries[activeTab] && (
            <>
              <button
                onClick={() => setSearchQueries(prev => ({ ...prev, [activeTab]: '' }))}
                className={cn(
                  "absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-full transition-colors z-10",
                  isDarkMode ? "text-slate-400 hover:text-slate-200 hover:bg-slate-600" : "text-slate-400 hover:text-slate-600 hover:bg-slate-200"
                )}
              >
                <X className="w-3.5 h-3.5" />
              </button>
              <div key={searchQueries[activeTab]} className="absolute bottom-0 left-0 h-0.5 bg-blue-500 animate-shrink" />
            </>
          )}
        </div>
      </div>

      {/* Active Filter Banner */}
      {currentSearchQuery && (
        <div className="px-4 pt-3 pb-0">
          <div className={cn(
            "border px-4 py-2 rounded-lg flex items-center justify-between animate-in fade-in transition-colors",
            isDarkMode 
              ? "bg-blue-900/30 border-blue-800 text-blue-300" 
              : "bg-blue-50 border-blue-200 text-blue-800"
          )}>
            <div className="flex items-center gap-2 text-sm">
              <Filter className={cn("w-4 h-4", isDarkMode ? "text-blue-400" : "text-blue-600")} />
              <span>
                Mostrando resultados filtrados por: <strong className="font-bold">"{currentSearchQuery}"</strong> na aba <strong className="uppercase">{activeTab}</strong>.
              </span>
            </div>
            <button
              onClick={() => setSearchQueries(prev => ({ ...prev, [activeTab]: '' }))}
              className={cn(
                "text-xs font-bold px-3 py-1.5 rounded-md transition-colors",
                isDarkMode 
                  ? "bg-blue-900/30 hover:bg-blue-800 text-blue-400" 
                  : "bg-blue-100 hover:bg-blue-200 text-blue-700"
              )}
            >
              Limpar Filtro
            </button>
          </div>
        </div>
      )}

      {/* Main Board - Compact Columns */}
      <DragDropContext onDragEnd={handleDragEnd}>
        <main className="flex-1 overflow-x-auto p-4 snap-x snap-mandatory custom-scrollbar">
          <div className="flex gap-4 min-w-max h-full items-start">
            {COLUMNS.map((col) => {
              const columnProducts = filteredProducts.filter((p) => p.status === col.id);
            
            let filteredColumnProducts = columnProducts;
            if (dateFilters[col.id]) {
              const [y, m, d] = dateFilters[col.id].split('-');
              filteredColumnProducts = columnProducts.filter(p => {
                if (!p.createdAt) return false;
                const date = new Date(p.createdAt);
                return date.getFullYear() === parseInt(y) &&
                       (date.getMonth() + 1) === parseInt(m) &&
                       date.getDate() === parseInt(d);
              });
            }

            let sortedProducts = [...filteredColumnProducts];
            // Inject location dynamically from dbLocationsMap if it exists
            sortedProducts = sortedProducts.map(p => {
              const sanitizedId = p.ref.toUpperCase().replace(/\//g, '-');
              const mappedLoc = dbLocationsMap[sanitizedId];
              return { ...p, location: mappedLoc || p.location };
            });

            if (activeTab === 'SEPARACAO') {
              sortedProducts.sort((a, b) => {
                if (sortConfig[col.id] === 'asc') {
                  const descCompare = a.description.localeCompare(b.description);
                  return descCompare !== 0 ? descCompare : a.ref.localeCompare(b.ref);
                } else if (sortConfig[col.id] === 'desc') {
                  const descCompare = b.description.localeCompare(a.description);
                  return descCompare !== 0 ? descCompare : b.ref.localeCompare(a.ref);
                } else {
                  const locA = a.location || 'ZZZZZ';
                  const locB = b.location || 'ZZZZZ';
                  if (locA !== locB) return locA.localeCompare(locB);
                  
                  const timeA = a.createdAt || 0;
                  const timeB = b.createdAt || 0;
                  if (timeA === timeB) return a.description.localeCompare(b.description);
                  return timeA - timeB;
                }
              });
            } else {
              sortedProducts.sort((a, b) => {
                if (sortConfig[col.id] === 'asc') {
                  const descCompare = a.description.localeCompare(b.description);
                  return descCompare !== 0 ? descCompare : a.ref.localeCompare(b.ref);
                } else if (sortConfig[col.id] === 'desc') {
                  const descCompare = b.description.localeCompare(a.description);
                  return descCompare !== 0 ? descCompare : b.ref.localeCompare(a.ref);
                } else {
                  // Default: oldest first (new items at the bottom)
                  const timeA = a.createdAt || 0;
                  const timeB = b.createdAt || 0;
                  if (timeA === timeB) return a.description.localeCompare(b.description);
                  return timeA - timeB;
                }
              });
            }

            const Icon = col.icon;
            const isAllSelected = columnProducts.length > 0 && columnProducts.every(p => selectedProducts.has(p.id));

            return (
              <div key={col.id} className={cn(
                "w-[85vw] md:w-[400px] shrink-0 snap-center flex flex-col rounded-xl shadow-sm border max-h-[calc(100vh-7rem)] overflow-hidden transition-colors",
                isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
              )}>
                {/* Column Header */}
                <div className={cn(
                  "flex items-center justify-between p-3 border-b transition-colors",
                  isDarkMode ? "bg-slate-900 border-slate-800" : col.bgColor,
                  isDarkMode ? (
                    col.id === 'AGUARDANDO' ? 'text-amber-400' :
                    col.id === 'PRONTA' ? 'text-emerald-400' :
                    col.id === 'EM_FALTA' ? 'text-rose-400' :
                    'text-slate-400'
                  ) : col.color
                )}>
                  <div className="flex items-center gap-2">
                    {activeTab === 'PRODUCAO' && (
                      <button 
                        onClick={() => toggleSelectAll(col.id, columnProducts)}
                        className={cn("p-0.5 rounded transition-colors", isDarkMode ? "hover:bg-white/10" : "hover:bg-black/5")}
                        title={isAllSelected ? "Desmarcar todos" : "Marcar todos"}
                      >
                        {isAllSelected ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4 opacity-70" />}
                      </button>
                    )}
                    <Icon className="w-4 h-4" />
                    <h2 className="font-bold uppercase tracking-wider text-xs flex items-center gap-2">
                      {col.title}
                      {col.id === 'PROXIMA_SEMANA' && (
                        <input 
                          type="date" 
                          value={nextWeekDate}
                          onChange={(e) => setNextWeekDate(e.target.value)}
                          className={cn(
                            "text-[10px] rounded px-1 py-0.5 outline-none cursor-pointer border",
                            isDarkMode ? "bg-slate-800 border-slate-700 text-slate-400" : "bg-white/50 border-slate-200 text-slate-700"
                          )}
                        />
                      )}
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex items-center">
                      <input
                        type="date"
                        value={dateFilters[col.id]}
                        onChange={(e) => setDateFilters(prev => ({ ...prev, [col.id]: e.target.value }))}
                        className={cn(
                          "text-[10px] rounded px-1 py-0.5 outline-none cursor-pointer w-[95px] border transition-colors",
                          isDarkMode ? "bg-slate-800 border-slate-700 text-slate-400" : "bg-white/50 border-slate-200 text-slate-700"
                        )}
                        title="Filtrar por data de inclusão"
                      />
                      {dateFilters[col.id] && (
                        <button 
                          onClick={() => setDateFilters(prev => ({ ...prev, [col.id]: '' }))} 
                          className={cn(
                            "absolute right-1 rounded-full p-0.5 transition-colors",
                            isDarkMode ? "text-slate-300 hover:text-white bg-slate-700" : "text-slate-500 hover:text-slate-700 bg-white/80"
                          )}
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      )}
                    </div>
                    <button 
                      onClick={() => toggleSort(col.id)} 
                      className={cn(
                        "p-1 rounded transition-colors",
                        isDarkMode 
                          ? (sortConfig[col.id] ? "bg-white/20" : "hover:bg-white/10") 
                          : (sortConfig[col.id] ? "bg-black/10" : "hover:bg-black/5")
                      )}
                      title={sortConfig[col.id] === 'asc' ? "Ordenado A-Z" : sortConfig[col.id] === 'desc' ? "Ordenado Z-A" : "Ordenar"}
                    >
                      {sortConfig[col.id] === 'asc' ? <ArrowDownAZ className="w-4 h-4 text-emerald-500" /> : 
                       sortConfig[col.id] === 'desc' ? <ArrowUpZA className="w-4 h-4 text-emerald-500" /> : 
                       <ArrowUpDown className="w-4 h-4 opacity-70" />}
                    </button>
                    <div className={cn(
                      "text-[10px] font-bold px-2 py-0.5 rounded-full shadow-sm border transition-colors",
                      isDarkMode ? "bg-slate-800 text-white border-slate-700" : "bg-white text-current border-current/10"
                    )}>
                      {columnProducts.length}
                    </div>
                  </div>
                </div>

                  {/* Quick Add Input */}
                  {activeTab === 'PRODUCAO' && col.id === 'AGUARDANDO' && <QuickAddInput status={col.id} isDarkMode={isDarkMode} terminalId={terminalId} />}

                {/* Column Content - List Format */}
                <Droppable droppableId={col.id}>
                  {(provided, snapshot) => (
                    <div 
                      className={cn(
                        "flex-1 overflow-y-auto custom-scrollbar p-2 transition-colors",
                        snapshot.isDraggingOver ? (isDarkMode ? "bg-blue-900/20" : "bg-blue-50/50") : ""
                      )}
                      ref={provided.innerRef}
                      {...provided.droppableProps}
                    >
                      {sortedProducts.length > 0 ? (
                        <div className="flex flex-col gap-0">
                          {sortedProducts.map((product, index) => (
                            <Draggable key={product.id} draggableId={product.id} index={index} isDragDisabled={activeTab !== 'PRODUCAO'}>
                              {(provided, snapshot) => (
                                <div
                                  ref={provided.innerRef}
                                  {...provided.draggableProps}
                                  {...provided.dragHandleProps}
                                  style={{
                                    ...provided.draggableProps.style,
                                    opacity: snapshot.isDragging ? 0.8 : 1,
                                  }}
                                >
                                  <ProductRow
                                    index={index}
                                    product={product}
                                    isDuplicate={refCounts[product.ref] > 1}
                                    isSelected={selectedProducts.has(product.id)}
                                    onToggleSelect={() => toggleSelection(product.id)}
                                    onMove={moveProduct}
                                    onUpdateObs={updateObs}
                                    onUpdateProduct={updateProduct}
                                    onRemove={removeProduct}
                                    onAcknowledge={acknowledgeNew}
                                    readOnly={activeTab !== 'PRODUCAO'}
                                    activeTab={activeTab}
                                    isCompactMode={compactModes[activeTab]}
                                    isDarkMode={isDarkMode}
                                    terminalId={terminalId}
                                  />
                                </div>
                              )}
                            </Draggable>
                          ))}
                          {provided.placeholder}
                        </div>
                      ) : (
                        <div className="flex flex-col items-center justify-center h-40 text-slate-400 text-xs">
                          <Icon className="w-8 h-8 mb-2 opacity-20" />
                          <p>Nenhum produto nesta lista.</p>
                          {provided.placeholder}
                        </div>
                      )}
                    </div>
                  )}
                </Droppable>
              </div>
            );
          })}
        </div>
      </main>
      </DragDropContext>

      {/* Bulk Actions Bar */}
      {selectedProducts.size > 0 && activeTab === 'PRODUCAO' && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-2xl flex items-center gap-4 z-50 animate-in slide-in-from-bottom-10">
          <div className="flex items-center gap-2 bg-slate-800 px-3 py-1.5 rounded-xl">
            <span className="font-bold text-blue-400">{selectedProducts.size}</span>
            <span className="text-sm text-slate-300">selecionados</span>
          </div>
          <div className="w-px h-6 bg-slate-700"></div>
          <div className="flex items-center gap-2">
            <button onClick={() => moveSelectedProducts('AGUARDANDO')} className="flex items-center gap-1.5 px-3 py-1.5 hover:bg-slate-800 rounded-lg text-sm transition-colors text-amber-400">
              <Clock className="w-4 h-4" /> Aguardando
            </button>
            <button onClick={() => moveSelectedProducts('PRONTA')} className="flex items-center gap-1.5 px-3 py-1.5 hover:bg-slate-800 rounded-lg text-sm transition-colors text-emerald-400">
              <CheckCircle2 className="w-4 h-4" /> Pronta
            </button>
            <button onClick={() => moveSelectedProducts('EM_FALTA')} className="flex items-center gap-1.5 px-3 py-1.5 hover:bg-slate-800 rounded-lg text-sm transition-colors text-rose-400">
              <AlertCircle className="w-4 h-4" /> Falta
            </button>
            <button onClick={() => moveSelectedProducts('PROXIMA_SEMANA')} className="flex items-center gap-1.5 px-3 py-1.5 hover:bg-slate-800 rounded-lg text-sm transition-colors text-slate-300">
              <CalendarDays className="w-4 h-4" /> Próx. Semana
            </button>
          </div>
          <div className="w-px h-6 bg-slate-700"></div>
          <button onClick={deleteSelectedProducts} className="p-2 hover:bg-rose-900/50 text-rose-400 rounded-lg transition-colors" title="Excluir selecionados">
            <Trash2 className="w-4 h-4" />
          </button>
          <button onClick={() => setSelectedProducts(new Set())} className="p-2 hover:bg-slate-800 text-slate-400 rounded-lg transition-colors ml-2" title="Cancelar seleção">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Database Management Modal */}
      {isDbModalOpen && (
        <DatabaseManagerModal onClose={() => setIsDbModalOpen(false)} isDarkMode={isDarkMode} />
      )}

      {/* Backup Config Modal */}
      {isBackupModalOpen && (
        <BackupConfigModal onClose={() => setIsBackupModalOpen(false)} isDarkMode={isDarkMode} />
      )}

      {/* Password Modal for Production */}
      {showPasswordModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
          <div className={cn(
            "rounded-2xl shadow-2xl border w-full max-w-sm overflow-hidden animate-in fade-in zoom-in duration-200",
            isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
          )}>
            <div className="p-6 text-center">
              <div className={cn(
                "w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4",
                isDarkMode ? "bg-blue-900/30 text-blue-400" : "bg-blue-50 text-blue-600"
              )}>
                <LogIn className="w-8 h-8" />
              </div>
              <h3 className={cn("text-xl font-bold mb-2", isDarkMode ? "text-slate-100" : "text-slate-800")}>Acesso Restrito</h3>
              <p className={cn("text-sm mb-6", isDarkMode ? "text-slate-400" : "text-slate-500")}>Digite a senha para acessar a aba de Produção.</p>
              
              <form onSubmit={handlePasswordSubmit} className="space-y-4">
                <input
                  type="password"
                  autoFocus
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Senha de acesso..."
                  className={cn(
                    "w-full px-4 py-3 border-transparent rounded-xl text-center text-lg font-bold tracking-widest outline-none transition-all",
                    isDarkMode ? "bg-slate-800 text-slate-100 focus:bg-slate-700 focus:border-blue-500 focus:ring-blue-900" : "bg-slate-100 text-slate-800 focus:bg-white focus:border-blue-500 focus:ring-blue-200"
                  )}
                />
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => setShowPasswordModal(false)}
                    className={cn(
                      "flex-1 px-4 py-3 font-bold rounded-xl transition-colors",
                      isDarkMode ? "text-slate-400 hover:bg-slate-800" : "text-slate-600 hover:bg-slate-100"
                    )}
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="flex-1 px-4 py-3 bg-blue-600 text-white font-bold hover:bg-blue-700 rounded-xl shadow-lg transition-all"
                  >
                    Entrar
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Custom Confirm Modal */}
      {confirmDialog.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
          <div className={cn(
            "rounded-2xl shadow-2xl border w-full max-w-sm overflow-hidden animate-in fade-in zoom-in duration-200",
            isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
          )}>
            <div className="p-6 text-center">
              <div className={cn(
                "w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4",
                confirmDialog.isDanger 
                  ? (isDarkMode ? "bg-rose-900/30 text-rose-400" : "bg-rose-50 text-rose-600")
                  : (isDarkMode ? "bg-blue-900/30 text-blue-400" : "bg-blue-50 text-blue-600")
              )}>
                {confirmDialog.isDanger ? <AlertTriangle className="w-8 h-8" /> : <AlertCircle className="w-8 h-8" />}
              </div>
              <h3 className={cn("text-xl font-bold mb-2", isDarkMode ? "text-slate-100" : "text-slate-800")}>{confirmDialog.title}</h3>
              <p className={cn("text-sm mb-6", isDarkMode ? "text-slate-400" : "text-slate-500")}>{confirmDialog.message}</p>
              
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setConfirmDialog(prev => ({ ...prev, isOpen: false }))}
                  className={cn(
                    "flex-1 px-4 py-3 font-bold rounded-xl transition-colors",
                    isDarkMode ? "text-slate-400 hover:bg-slate-800" : "text-slate-600 hover:bg-slate-100"
                  )}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={confirmDialog.onConfirm}
                  className={cn("flex-1 px-4 py-3 text-white font-bold rounded-xl shadow-lg transition-all", confirmDialog.isDanger ? "bg-rose-600 hover:bg-rose-700" : "bg-blue-600 hover:bg-blue-700")}
                >
                  {confirmDialog.confirmText || 'Confirmar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pronta Prompt Modal */}
      {prontaPrompt.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
          <div className={cn(
            "rounded-2xl shadow-2xl border w-full max-w-md overflow-hidden animate-in fade-in zoom-in duration-200 flex flex-col max-h-[90vh]",
            isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
          )}>
            <div className={cn("p-6 text-center border-b shrink-0", isDarkMode ? "border-slate-800" : "border-slate-100")}>
              <div className={cn(
                "w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4",
                isDarkMode ? "bg-emerald-900/30 text-emerald-400" : "bg-emerald-50 text-emerald-600"
              )}>
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <h3 className={cn("text-xl font-bold mb-2", isDarkMode ? "text-slate-100" : "text-slate-800")}>Mover para Cartela Pronta</h3>
              <p className={cn("text-sm", isDarkMode ? "text-slate-400" : "text-slate-500")}>Informe a quantidade produzida para cada item.</p>
            </div>
            
            <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
              <div className="space-y-4">
                {prontaPrompt.items.map(product => (
                  <div key={product.id} className={cn(
                    "flex items-center justify-between gap-4 p-3 rounded-xl border transition-colors",
                    isDarkMode ? "bg-slate-800/50 border-slate-800" : "bg-slate-50 border-slate-100"
                  )}>
                    <div className="min-w-0 flex-1">
                      <div className={cn("font-mono text-xs font-bold mb-1", isDarkMode ? "text-slate-500" : "text-slate-600")}>{product.ref}</div>
                      <div className={cn("text-sm font-medium truncate", isDarkMode ? "text-slate-200" : "text-slate-800")} title={product.description}>{product.description}</div>
                    </div>
                    <div className="shrink-0 w-24">
                      <input
                        type="number"
                        min="1"
                        value={prontaQuantities[product.id] || ''}
                        onChange={(e) => setProntaQuantities(prev => ({ ...prev, [product.id]: parseInt(e.target.value) || 0 }))}
                        className={cn(
                          "w-full px-3 py-2 rounded-lg text-center font-bold outline-none transition-all",
                          isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 focus:border-emerald-500 focus:ring-emerald-900" : "bg-white border-slate-300 text-slate-800 focus:border-emerald-500 focus:ring-emerald-200"
                        )}
                        placeholder="Qtd"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className={cn("p-6 border-t shrink-0 flex gap-3", isDarkMode ? "border-slate-800" : "border-slate-100")}>
              <button
                type="button"
                onClick={() => {
                  setProntaPrompt({ isOpen: false, items: [] });
                  setProntaQuantities({});
                }}
                className={cn(
                  "flex-1 px-4 py-3 font-bold rounded-xl transition-colors",
                  isDarkMode ? "bg-slate-800 text-slate-400 hover:bg-slate-700" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                )}
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmMoveToPronta}
                className="flex-1 px-4 py-3 bg-emerald-600 text-white font-bold hover:bg-emerald-700 rounded-xl shadow-lg transition-all"
              >
                Sim, Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stats Modal */}
      {isStatsModalOpen && (
        <StatsModal 
          products={products}
          dbUsers={dbUsers}
          onClose={() => setIsStatsModalOpen(false)} 
          isDarkMode={isDarkMode}
          currentTab={activeTab}
        />
      )}

      {/* Notifications Toast Container */}
      <div className="fixed top-6 right-6 z-[200] flex flex-col gap-3 pointer-events-none">
        <AnimatePresence>
          {notifications.map(n => (
            <motion.div 
              key={n.id}
              layout
              initial={{ opacity: 0, x: 50, scale: 0.95 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.3 }}
              className="bg-emerald-500 text-white px-5 py-4 rounded-2xl shadow-2xl flex items-center gap-4 pointer-events-auto border-2 border-emerald-400"
            >
              <div className="bg-white/20 p-2 rounded-full shrink-0">
                <CheckCircle2 className="w-6 h-6 text-white" />
              </div>
              <div className="max-w-[250px]">
                <p className="font-bold text-base leading-tight mb-0.5">{n.title}</p>
                <p className="text-sm opacity-90 truncate">{n.message}</p>
              </div>
              <button 
                onClick={() => setNotifications(prev => prev.filter(notif => notif.id !== n.id))}
                className="ml-2 p-1.5 hover:bg-white/20 rounded-lg transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Terminal Identification Modal */}
      {showTerminalModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-[200] p-4">
          <div className={cn(
            "rounded-2xl shadow-2xl border w-full max-w-sm overflow-hidden animate-in fade-in zoom-in duration-200",
            isDarkMode ? "bg-slate-950 border-slate-800" : "bg-white border-slate-200"
          )}>
            <div className="p-6 text-center">
              <div className={cn(
                "w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4",
                isDarkMode ? "bg-blue-900/30 text-blue-400" : "bg-blue-50 text-blue-600"
              )}>
                <UserPlus className="w-8 h-8" />
              </div>
              <h3 className={cn("text-xl font-bold mb-2", isDarkMode ? "text-slate-100" : "text-slate-800")}>Identificação de Operador</h3>
              <p className={cn("text-sm mb-6", isDarkMode ? "text-slate-400" : "text-slate-500")}>Selecione quem está operando este terminal para registros de auditoria.</p>
              
              <form onSubmit={handleSetTerminal} className="space-y-4 text-left">
                <div>
                  <label className={cn("block text-xs font-bold uppercase mb-2 ml-1", isDarkMode ? "text-slate-500" : "text-slate-400")}>Operador Responsável</label>
                  {dbUsers.length > 0 ? (
                    <div className="space-y-4">
                      <div className="relative">
                        <select
                          required
                          value={terminalInput}
                          onChange={(e) => {
                            setTerminalInput(e.target.value);
                            setOperatorPassword('');
                            setIsPasswordIncorrect(false);
                          }}
                          className={cn(
                            "w-full px-4 py-3 border rounded-xl text-lg font-medium outline-none transition-all appearance-none cursor-pointer",
                            isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 focus:border-blue-500" : "bg-slate-100 border-slate-200 text-slate-800 focus:bg-white focus:border-blue-500"
                          )}
                        >
                          <option value="">Selecione um operador...</option>
                          {dbUsers.sort((a,b) => a.name.localeCompare(b.name)).map(u => (
                            <option key={u.id} value={u.name}>{u.name} ({u.role})</option>
                          ))}
                        </select>
                        <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none opacity-50">
                          <ChevronDown className="w-5 h-5" />
                        </div>
                      </div>

                      {terminalInput && dbUsers.find(u => u.name === terminalInput)?.password ? (
                        <div className="animate-in fade-in slide-in-from-top-2">
                          <label className={cn("block text-xs font-bold uppercase mb-2 ml-1", isDarkMode ? "text-slate-500" : "text-slate-400")}>Senha do Operador</label>
                          <input
                            type="password"
                            required
                            autoFocus
                            value={operatorPassword}
                            onChange={(e) => {
                              setOperatorPassword(e.target.value);
                              setIsPasswordIncorrect(false);
                            }}
                            placeholder="••••••"
                            className={cn(
                              "w-full px-4 py-3 border rounded-xl text-center text-lg font-bold tracking-widest outline-none transition-all",
                              isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 placeholder:text-slate-600" : "bg-slate-100 border-slate-200 text-slate-800 placeholder:text-slate-300",
                              isPasswordIncorrect ? "border-rose-500 focus:border-rose-500 ring-4 ring-rose-500/10" : "focus:border-blue-500"
                            )}
                          />
                          {isPasswordIncorrect && (
                            <p className="text-[10px] text-rose-500 font-bold mt-1 ml-1">Senha incorreta. Tente novamente.</p>
                          )}
                        </div>
                      ) : terminalInput && (
                        <div className="animate-in fade-in slide-in-from-top-2">
                          <label className={cn("block text-xs font-bold uppercase mb-2 ml-1 flex items-center justify-between", isDarkMode ? "text-slate-500" : "text-slate-400")}>
                            <span>Criar Nova Senha</span>
                            <span className="text-[9px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full dark:bg-blue-900/30 dark:text-blue-400">1º Acesso</span>
                          </label>
                          <input
                            type="password"
                            required
                            autoFocus
                            value={operatorPassword}
                            onChange={(e) => setOperatorPassword(e.target.value)}
                            placeholder="Crie sua senha..."
                            className={cn(
                              "w-full px-4 py-3 border rounded-xl text-center text-lg font-bold tracking-widest outline-none transition-all",
                              isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 placeholder:text-slate-600 focus:border-blue-500" : "bg-slate-100 border-slate-200 text-slate-800 placeholder:text-slate-300 focus:border-blue-500"
                            )}
                          />
                          <p className="text-[10px] text-emerald-600 font-bold mt-1 ml-1">Primeiro acesso! Defina uma senha para sua conta.</p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <p className="text-xs text-amber-600 font-medium italic">Nenhum operador cadastrado no banco. Digite um nome temporário:</p>
                      <input
                        type="text"
                        autoFocus
                        required
                        value={terminalInput}
                        onChange={(e) => setTerminalInput(e.target.value)}
                        placeholder="Nome do Operador / Terminal..."
                        className={cn(
                          "w-full px-4 py-3 border rounded-xl text-center text-lg font-medium outline-none transition-all",
                          isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 focus:border-blue-500" : "bg-slate-100 border-slate-200 text-slate-800 focus:bg-white focus:border-blue-500"
                        )}
                      />
                    </div>
                  )}
                </div>
                
                <button
                  type="submit"
                  disabled={!terminalInput}
                  className="w-full px-4 py-3 bg-blue-600 text-white font-bold hover:bg-blue-700 rounded-xl shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Confirmar e Entrar
                </button>

                <p className={cn("text-[10px] text-center mt-4", isDarkMode ? "text-slate-500" : "text-slate-400")}>
                  A identificação será salva neste computador. Para trocar, use o menu de configurações.
                </p>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// --- Components ---

function QuickAddInput({ status, isDarkMode, terminalId }: { status: Status, isDarkMode: boolean, terminalId: string }) {
  const [refInput, setRefInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = refInput.trim();
    if (!input) return;

    // Split by any whitespace (newlines, spaces, tabs)
    const refs = input.split(/\s+/).filter(r => r.length > 0);
    if (refs.length === 0) return;

    setIsLoading(true);
    try {
      const batch = writeBatch(db);
      let addedCount = 0;
      let notFoundRefs: string[] = [];

      // Process in chunks of 30 for Firestore 'in' query if we wanted to optimize,
      // but for simplicity and reliability with large lists, we'll fetch them.
      // To avoid hitting rate limits or being too slow, we'll do them in parallel.
      
      const fetchPromises = refs.map(async (ref) => {
        const sanitizedRef = ref.replace(/\//g, '-');
        const dbDoc = await getDoc(doc(db, 'products_db', sanitizedRef));
        if (dbDoc.exists()) {
          const data = dbDoc.data();
          const description = data.description;
          const location = data.location || '';
          const newDocRef = doc(collection(db, 'kanban_board'));
          batch.set(newDocRef, {
            ref: sanitizedRef,
            description,
            status,
            obs: '',
            createdAt: Date.now(),
            isNew: true,
            location
          });
          addAuditLog(batch, 'CREATED', { id: newDocRef.id, ref: sanitizedRef }, { details: 'Created via QuickAddInput' }, terminalId);
          addedCount++;
        } else {
          notFoundRefs.push(ref);
        }
      });

      await Promise.all(fetchPromises);

      if (addedCount > 0) {
        await batch.commit();
      }

      if (notFoundRefs.length > 0) {
        alert(`Os seguintes REFs não foram encontrados no banco: ${notFoundRefs.join(', ')}`);
      }

      setRefInput('');
    } catch (error) {
      console.error("Error adding products:", error);
      alert("Erro ao adicionar produtos. Verifique sua conexão.");
    } finally {
      setIsLoading(false);
      setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
        }
      }, 50);
    }
  };

  return (
    <form onSubmit={handleAdd} className={cn(
      "px-3 py-2 border-b flex items-center gap-2 transition-colors",
      isDarkMode ? "bg-slate-900/50 border-slate-800" : "bg-slate-50/30 border-slate-100"
    )}>
      <Plus className={cn("w-3.5 h-3.5 shrink-0", isDarkMode ? "text-slate-500" : "text-slate-400")} />
      <textarea
        ref={textareaRef}
        value={refInput}
        onChange={(e) => setRefInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleAdd(e as any);
          }
        }}
        placeholder="Cole vários REFs aqui e aperte Enter..."
        disabled={isLoading}
        className={cn(
          "flex-1 bg-transparent border-none text-xs focus:outline-none focus:ring-0 font-mono resize-none py-1 h-6 custom-scrollbar transition-colors",
          isDarkMode ? "text-slate-300 placeholder:text-slate-600" : "text-slate-700 placeholder:text-slate-400"
        )}
      />
      {isLoading && <Loader2 className="w-3 h-3 animate-spin text-blue-500 shrink-0" />}
    </form>
  );
}

interface ProductRowProps {
  product: Product;
  index: number;
  isDuplicate: boolean;
  isSelected: boolean;
  onToggleSelect: () => void;
  onMove: (p: Product, status: Status) => void;
  onUpdateObs: (p: Product, obs: string) => void;
  onUpdateProduct: (p: Product, data: Partial<Product>) => void;
  onRemove: (p: Product) => void;
  onAcknowledge?: (p: Product) => void;
  readOnly?: boolean;
  activeTab: Tab;
  isCompactMode?: boolean;
  isDarkMode: boolean;
  terminalId: string;
}

const ProductRow: React.FC<ProductRowProps> = ({
  product,
  index,
  isDuplicate,
  isSelected,
  onToggleSelect,
  onMove,
  onUpdateObs,
  onUpdateProduct,
  onRemove,
  onAcknowledge,
  readOnly = false,
  activeTab,
  isCompactMode = false,
  isDarkMode,
  terminalId
}) => {
  const [tempObs, setTempObs] = useState(product.obs || '');
  const [isObsPopoverOpen, setIsObsPopoverOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<'bottom' | 'top'>('bottom');
  const [popoverPosition, setPopoverPosition] = useState<'bottom' | 'top'>('bottom');
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const popoverPortalRef = useRef<HTMLDivElement>(null);
  const obsPopoverRef = useRef<HTMLDivElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const [menuRect, setMenuRect] = useState<{ top: number; right: number; bottom: number } | null>(null);
  const [popoverRect, setPopoverRect] = useState<{ top: number; right: number; bottom: number } | null>(null);

  const handleFileAttachment = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 800000) {
      alert("Arquivo muito grande. O limite é de 800KB para garantir a performance.");
      return;
    }

    const reader = new FileReader();
    reader.onload = async (readerEvent) => {
      const content = readerEvent.target?.result as string;
      const fileType = file.name.split('.').pop()?.toLowerCase();
      
      onUpdateProduct(product, {
        attachment: {
          name: file.name,
          type: fileType || 'unknown',
          content: content
        }
      });
      setIsMenuOpen(false);
    };

    if (file.type === 'text/plain') {
      reader.readAsText(file);
    } else {
      reader.readAsDataURL(file);
    }
  };

  useEffect(() => {
    setTempObs(product.obs || '');
  }, [product.obs]);

  useEffect(() => {
    const currentObs = product.obs || '';
    if (tempObs !== currentObs) {
      const timeoutId = setTimeout(() => {
        onUpdateObs(product, tempObs);
      }, 5000);
      return () => clearTimeout(timeoutId);
    }
  }, [tempObs, product.obs, onUpdateObs, product]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        menuRef.current && !menuRef.current.contains(event.target as Node) &&
        (!portalRef.current || !portalRef.current.contains(event.target as Node))
      ) {
        setIsMenuOpen(false);
      }
      if (
        obsPopoverRef.current && !obsPopoverRef.current.contains(event.target as Node) &&
        (!popoverPortalRef.current || !popoverPortalRef.current.contains(event.target as Node))
      ) {
        if (isObsPopoverOpen) {
          if (tempObs !== product.obs) {
            onUpdateObs(product, tempObs);
          }
          setIsObsPopoverOpen(false);
        }
      }
    };
    
    const handleScroll = () => {
      setIsMenuOpen(false);
      if (isObsPopoverOpen) {
        if (tempObs !== product.obs) {
          onUpdateObs(product, tempObs);
        }
        setIsObsPopoverOpen(false);
      }
    };

    if (isMenuOpen || isObsPopoverOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('scroll', handleScroll, { capture: true });
    };
  }, [isMenuOpen, isObsPopoverOpen, tempObs, product, onUpdateObs]);

  const handleObsBlur = () => {
    if (tempObs !== product.obs) {
      onUpdateObs(product, tempObs);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      (e.currentTarget as HTMLElement).blur();
    }
  };

  const toggleMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isMenuOpen) {
      const rect = e.currentTarget.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setMenuPosition(spaceBelow < 250 ? 'top' : 'bottom');
      setMenuRect({
        top: rect.top,
        right: window.innerWidth - rect.right,
        bottom: rect.bottom
      });
    }
    setIsMenuOpen(!isMenuOpen);
  };
  
  const toggleObsPopover = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsMenuOpen(false);
    if (!isObsPopoverOpen) {
      if (obsPopoverRef.current) {
        const rect = obsPopoverRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        setPopoverPosition(spaceBelow < 250 ? 'top' : 'bottom');
        setPopoverRect({
          top: rect.top,
          right: window.innerWidth - rect.right,
          bottom: rect.bottom
        });
      }
      setIsObsPopoverOpen(true);
      setTimeout(() => inputRef.current?.focus(), 50);
    } else {
      setIsObsPopoverOpen(false);
    }
  };

  // Keyword logic
  const obsLower = tempObs.toLowerCase();
  const hasFalta = obsLower.includes('falta');
  const hasCartela = obsLower.includes('ct') || obsLower.includes('cartela');
  const hasZero = obsLower.includes('zerou') || obsLower.includes('zero') || obsLower.includes('0');

  // Check if item was added today
  const isToday = (timestamp?: number) => {
    if (!timestamp) return false;
    const date = new Date(timestamp);
    const today = new Date();
    return date.getDate() === today.getDate() &&
           date.getMonth() === today.getMonth() &&
           date.getFullYear() === today.getFullYear();
  };

  const isReleasedToday = activeTab === 'CONFERENCIA' && product.status === 'PRONTA' && isToday(product.movedToProntaAt);

  // Row Styling
  const isZebra = index % 2 === 0;
  let baseBg = isZebra 
    ? (isDarkMode ? 'bg-slate-900' : 'bg-white') 
    : (isDarkMode ? 'bg-slate-950/40' : 'bg-slate-50');
  
  let indicatorClass = "border-l-transparent";
  let badgeClass = isDarkMode 
    ? "bg-slate-800 text-slate-400 border-slate-800" 
    : "bg-slate-100 text-slate-600 border-slate-200";
  
  if (isReleasedToday) {
    indicatorClass = "border-l-emerald-500";
    badgeClass = isDarkMode 
      ? "bg-emerald-900/30 text-emerald-400 border-emerald-800" 
      : "bg-emerald-100 text-emerald-800 border-emerald-200";
    if (isDarkMode) baseBg = "bg-emerald-950/40";
  } else if (isDuplicate) {
    indicatorClass = "border-l-red-500";
    badgeClass = isDarkMode 
      ? "bg-red-900/30 text-red-400 border-red-800" 
      : "bg-red-100 text-red-700 border-red-200";
    if (isDarkMode) baseBg = "bg-red-950/40";
  } else if (hasZero) {
    indicatorClass = "border-l-red-600";
    if (isDarkMode) baseBg = "bg-red-950/40";
  } else if (hasCartela) {
    indicatorClass = "border-l-orange-500";
    if (isDarkMode) baseBg = "bg-orange-950/40";
  } else if (hasFalta) {
    indicatorClass = "border-l-red-400";
    if (isDarkMode) baseBg = "bg-rose-950/40";
  } else if (tempObs) {
    indicatorClass = "border-l-yellow-400";
    if (isDarkMode) baseBg = "bg-yellow-950/40";
  }

  // Input Styling
  const isEmpty = !tempObs;
  let wrapperClasses = isDarkMode 
    ? "bg-slate-800 border-slate-700 text-slate-300" 
    : "bg-white border-slate-200 text-slate-700";
  
  if (obsLower.includes('urgente') || obsLower.includes('urg')) {
    wrapperClasses = "bg-red-500 text-white border-red-600 animate-pulse font-bold";
  } else if (hasZero) {
    wrapperClasses = isDarkMode ? "bg-red-900/50 text-red-200 border-red-800 font-bold" : "bg-red-100 text-red-800 border-red-300 font-bold";
  } else if (hasFalta) {
    wrapperClasses = isDarkMode ? "bg-rose-900/50 text-rose-200 border-rose-800 font-bold" : "bg-rose-100 text-rose-700 border-rose-200 font-bold";
  } else if (hasCartela) {
    wrapperClasses = isDarkMode ? "bg-orange-900/50 text-orange-200 border-orange-800 font-bold" : "bg-orange-100 text-orange-800 border-orange-200 font-bold";
  } else if (obsLower.includes('prioridade') || obsLower.includes('prio')) {
    wrapperClasses = isDarkMode ? "bg-purple-900/30 text-purple-300 border-purple-800 font-bold" : "bg-purple-100 text-purple-700 border-purple-200 font-bold";
  } else if (obsLower.includes('ok')) {
    wrapperClasses = isDarkMode ? "bg-emerald-900/30 text-emerald-400 border-emerald-800 font-bold" : "bg-emerald-100 text-emerald-700 border-emerald-200 font-bold";
  } else if (tempObs) {
    wrapperClasses = isDarkMode ? "bg-yellow-900/30 text-yellow-200 border-yellow-800 font-bold" : "bg-yellow-50 border-yellow-200 text-yellow-800 font-bold";
  }

  let dateAddedStr = 'Desconhecido';
  if (product.createdAt) {
    try {
      dateAddedStr = new Date(product.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    } catch (e) {}
  }

  return (
    <div 
      className={cn(
        "flex items-center transition-all group relative",
        isCompactMode 
          ? cn("gap-1 px-1 py-0.5 border-b transition-colors", isDarkMode ? "border-slate-800 hover:bg-slate-800/30" : "border-slate-200 hover:bg-slate-50") 
          : cn("gap-2 px-2 py-1.5 rounded-lg border shadow-sm transition-colors", isDarkMode ? "border-slate-800 hover:border-slate-700 shadow-slate-900/50" : "border-slate-200 hover:border-slate-300"),
        baseBg, 
        isSelected && (isCompactMode ? (isDarkMode ? "bg-blue-900/30 border-blue-800" : "bg-blue-50 border-blue-200") : "ring-2 ring-blue-500 border-transparent z-10")
      )}
    >
      {/* Status Indicator Line */}
      <div className={cn("absolute left-0 top-1.5 bottom-1.5 rounded-r-full", isCompactMode ? "w-0.5" : "w-1", indicatorClass !== "border-l-transparent" ? indicatorClass.replace('border-l-', 'bg-') : "bg-transparent")}></div>

      {/* Custom Tooltip for Date */}
      <div className={cn(
        "absolute left-1/2 -top-7 -translate-x-1/2 text-white text-[11px] font-medium px-2.5 py-1 rounded opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50 whitespace-nowrap shadow-lg",
        isDarkMode ? "bg-slate-800" : "bg-slate-900"
      )}>
        Adicionado em: {dateAddedStr}
        <div className={cn(
          "absolute -bottom-1 left-1/2 -translate-x-1/2 border-4 border-transparent",
          isDarkMode ? "border-t-slate-800" : "border-t-slate-900"
        )}></div>
      </div>

      {/* Selection Checkbox */}
      {!readOnly && (
        <div className="shrink-0 flex items-center justify-center w-5">
          <input 
            type="checkbox" 
            checked={isSelected}
            onChange={onToggleSelect}
            className={cn(
              "w-3.5 h-3.5 rounded text-blue-600 focus:ring-blue-500 cursor-pointer",
              isDarkMode ? "border-slate-600 bg-slate-800" : "border-slate-300 bg-white"
            )}
          />
        </div>
      )}

      {/* REF & Description */}
      <div className={cn("flex flex-col flex-1 min-w-0 pr-2", isCompactMode ? "gap-0" : "gap-0.5")}>
        <div className="flex items-center gap-2">
          <div className={cn("font-mono font-bold rounded border text-center shrink-0", isCompactMode ? "text-[10px] px-1 py-0 min-w-[2.5rem]" : "text-[11px] px-1.5 py-0.5 min-w-[3rem]", badgeClass)}>
            {product.ref}
          </div>
          
          <div 
            className={cn(
              "font-medium truncate transition-colors",
              isDarkMode ? "text-slate-100" : "text-slate-800",
              isCompactMode ? "text-[11px]" : "text-xs"
            )} 
            title={product.description}
          >
            {product.description}
          </div>
        </div>

        <div className="flex items-center gap-3">
          {product.barcode && (
            <div className={cn(
              "flex items-center gap-1 font-mono transition-colors",
              isDarkMode ? "text-slate-500" : "text-slate-400",
              isCompactMode ? "text-[8px]" : "text-[9px]"
            )}>
              <Barcode className={cn(isCompactMode ? "w-2.5 h-2.5" : "w-3 h-3")} />
              {product.barcode}
            </div>
          )}

          {product.attachment && (
            <button 
              onClick={(e) => {
                e.stopPropagation();
                if (product.attachment?.content) {
                  const blob = new Blob([product.attachment.content], { type: product.attachment.type === 'pdf' ? 'application/pdf' : 'text/plain' });
                  // If it's a data URL already, we use it directly
                  const link = document.createElement('a');
                  link.href = product.attachment.content.startsWith('data:') ? product.attachment.content : URL.createObjectURL(blob);
                  link.target = '_blank';
                  if (product.attachment.type !== 'pdf') link.download = product.attachment.name;
                  link.click();
                }
              }}
              className={cn(
                "flex items-center gap-1 hover:underline transition-colors uppercase font-bold",
                isDarkMode ? "text-blue-400" : "text-blue-600",
                isCompactMode ? "text-[8px]" : "text-[9px]"
              )}
            >
              <Paperclip className={cn(isCompactMode ? "w-2.5 h-2.5" : "w-3 h-3")} />
              {product.attachment.name}
            </button>
          )}
        </div>
      </div>

      {/* Badges, Observation & Action Menu */}
      <div className="flex items-center gap-0 shrink-0 justify-end ml-auto">
        
        {/* New Badge */}
        {product.isNew && (
          <button
            onClick={() => !readOnly && onAcknowledge && onAcknowledge(product)}
            className={cn(
              "inline-flex items-center justify-center h-[20px] px-1.5 rounded text-[9px] font-bold uppercase tracking-wider transition-colors",
              isDarkMode ? "bg-blue-900/30 text-blue-400 border border-blue-800 hover:bg-blue-800 hover:text-blue-300" : "bg-blue-100 text-blue-700 border border-blue-200 hover:bg-blue-200 hover:text-blue-800",
              !readOnly ? "cursor-pointer" : "cursor-default whitespace-nowrap"
            )}
            title={!readOnly ? "Clique para marcar como avaliado" : "Produto Novo"}
          >
            Novo {product.createdAt && (() => {
              try {
                return `• ${new Date(product.createdAt).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`;
              } catch (e) { return ''; }
            })()}
          </button>
        )}

        {/* Inline Observation Input */}
        <div className="relative shrink-0 flex items-center" ref={obsPopoverRef}>
          {!isEmpty && (
            <div 
              className={cn(
                "flex items-center gap-1 rounded border px-1.5 py-0.5 cursor-pointer hover:opacity-80 transition-opacity max-w-[150px]",
                wrapperClasses,
                isCompactMode && "h-5"
              )}
              onClick={(e) => {
                if (!readOnly) {
                  toggleObsPopover(e);
                }
              }}
              title={tempObs}
            >
              {hasZero && <AlertTriangle className={cn("text-red-700 shrink-0", isCompactMode ? "w-2.5 h-2.5" : "w-3 h-3")} />}
              <span className={cn("truncate uppercase", isCompactMode ? "text-[10px]" : "text-[11px]")}>
                {tempObs}
              </span>
            </div>
          )}
          
          {/* Quick Options Popover */}
          {isObsPopoverOpen && !readOnly && popoverRect && createPortal(
            <div 
              ref={popoverPortalRef}
              style={{ 
                right: popoverRect.right,
                ...(popoverPosition === 'top' 
                    ? { bottom: window.innerHeight - popoverRect.top + 4 } 
                    : { top: popoverRect.bottom + 4 })
              }}
              className={cn(
                "fixed w-64 border shadow-xl rounded-lg p-3 z-[1100] flex flex-col gap-2 animate-in fade-in zoom-in-95 duration-150 transition-colors",
                isDarkMode ? "bg-slate-800 border-slate-700" : "bg-white border-slate-200"
              )}
            >
              <div className={cn("text-[10px] font-bold uppercase transition-colors", isDarkMode ? "text-slate-500" : "text-slate-400")}>Opções Rápidas</div>
              <div className="flex flex-wrap gap-1.5">
                {['Falta', 'Urgente', 'Zerou', 'Cartela', 'Prioridade', 'OK'].map(opt => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      const newObs = tempObs ? `${tempObs} ${opt}` : opt;
                      setTempObs(newObs);
                      inputRef.current?.focus();
                    }}
                    className={cn(
                      "px-2 py-1 text-[10px] font-bold rounded transition-colors uppercase",
                      isDarkMode 
                        ? "bg-slate-700 hover:bg-blue-900/30 hover:text-blue-400 text-slate-300" 
                        : "bg-slate-100 hover:bg-blue-50 hover:text-blue-600 text-slate-600"
                    )}
                  >
                    {opt}
                  </button>
                ))}
              </div>
              <div className="flex gap-2 mt-1">
                <input
                  ref={inputRef}
                  type="text"
                  value={tempObs}
                  onChange={(e) => setTempObs(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      onUpdateObs(product, tempObs);
                      setIsObsPopoverOpen(false);
                    }
                  }}
                  placeholder="Digite a observação..."
                  className="flex-1 border border-slate-300 rounded px-2 py-1 text-xs focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                />
                <button
                  onClick={() => {
                    onUpdateObs(product, tempObs);
                    setIsObsPopoverOpen(false);
                  }}
                  className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded text-xs font-medium transition-colors"
                >
                  Salvar
                </button>
              </div>
            </div>,
            document.body
          )}
        </div>

        {/* Location Badge */}
        {activeTab !== 'PRODUCAO' && product.location && (
          <div className={cn(
            "inline-flex items-center justify-center min-w-[48px] h-[20px] text-[10px] font-bold uppercase tracking-wider px-1.5 rounded shadow-sm transition-colors",
            isDarkMode ? "text-green-50 bg-green-800 border border-green-600/50" : "text-white bg-green-700 border border-green-800"
          )}>
            {product.location}
          </div>
        )}

        {/* Action Menu */}
        {!readOnly && (
          <div className="shrink-0 relative ml-0.5" ref={menuRef}>
            <button
              onClick={toggleMenu}
              className="py-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded transition-colors"
              title="Ações"
            >
              <MoreVertical className="w-4 h-4" />
            </button>
            
            {isMenuOpen && menuRect && createPortal(
            <div 
              ref={portalRef}
              style={{
                right: menuRect.right,
                ...(menuPosition === 'top' 
                    ? { bottom: window.innerHeight - menuRect.top + 4 } 
                    : { top: menuRect.bottom + 4 })
              }}
              className={cn(
                "fixed w-48 bg-white rounded-md shadow-xl border border-slate-200 z-[1100] py-1 flex flex-col",
                isDarkMode ? "bg-slate-800 border-slate-700 shadow-slate-900/50" : "bg-white border-slate-200"
              )}
            >
              {isEmpty ? (
                <button
                  onClick={toggleObsPopover}
                  className={cn("flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors", isDarkMode ? "hover:bg-blue-900/30 text-blue-400" : "hover:bg-blue-50 text-blue-600")}
                >
                  <MessageSquare className="w-3.5 h-3.5" /> Adicionar Observação
                </button>
              ) : (
                <button
                  onClick={toggleObsPopover}
                  className={cn("flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors", isDarkMode ? "hover:bg-blue-900/30 text-blue-400" : "hover:bg-blue-50 text-blue-600")}
                >
                  <Edit2 className="w-3.5 h-3.5" /> Editar Observação
                </button>
              )}
              
              {!readOnly && (
                <>
                  <input 
                    type="file" 
                    ref={attachmentInputRef} 
                    className="hidden" 
                    accept=".pdf,.txt" 
                    onChange={handleFileAttachment}
                  />
                  <button 
                    onClick={() => attachmentInputRef.current?.click()}
                    className={cn("flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors", isDarkMode ? "hover:bg-blue-900/30 text-blue-400" : "hover:bg-blue-50 text-blue-600")}
                  >
                    <Paperclip className="w-3.5 h-3.5" /> {product.attachment ? "Substituir Arquivo" : "Subir Arquivos (PDF/TXT)"}
                  </button>
                </>
              )}

              {product.status !== 'AGUARDANDO' && (
                <button
                  onClick={() => { onMove(product, 'AGUARDANDO'); setIsMenuOpen(false); }}
                  className={cn("flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors", isDarkMode ? "hover:bg-amber-900/30 text-amber-400" : "hover:bg-amber-50 text-amber-600")}
                >
                  <Clock className="w-3.5 h-3.5" /> Mover para Aguardando
                </button>
              )}
              {product.status !== 'PRONTA' && (
                <button
                  onClick={() => { onMove(product, 'PRONTA'); setIsMenuOpen(false); }}
                  className={cn("flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors", isDarkMode ? "hover:bg-emerald-900/30 text-emerald-400" : "hover:bg-emerald-50 text-emerald-600")}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Mover para Pronta
                </button>
              )}
              {product.status !== 'EM_FALTA' && (
                <button
                  onClick={() => { onMove(product, 'EM_FALTA'); setIsMenuOpen(false); }}
                  className={cn("flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors", isDarkMode ? "hover:bg-rose-900/30 text-rose-400" : "hover:bg-rose-50 text-rose-600")}
                >
                  <AlertCircle className="w-3.5 h-3.5" /> Mover para Em Falta
                </button>
              )}
              {product.status !== 'PROXIMA_SEMANA' && (
                <button
                  onClick={() => { onMove(product, 'PROXIMA_SEMANA'); setIsMenuOpen(false); }}
                  className={cn("flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors", isDarkMode ? "hover:bg-slate-700 text-slate-300" : "hover:bg-slate-100 text-slate-900")}
                >
                  <CalendarDays className="w-3.5 h-3.5" /> Mover para Próx. Semana
                </button>
              )}
              <div className={cn("h-px my-1", isDarkMode ? "bg-slate-700" : "bg-slate-100")}></div>
              <button
                onClick={() => { onRemove(product); setIsMenuOpen(false); }}
                className={cn("flex items-center gap-2 px-3 py-2 text-xs text-left transition-colors", isDarkMode ? "hover:bg-red-900/30 text-red-400" : "hover:bg-red-50 text-red-600")}
              >
                <Trash2 className="w-3.5 h-3.5" /> Excluir Produto
              </button>
            </div>,
            document.body
          )}
        </div>
      )}
      </div>
    </div>
  );
}

function StatsModal({ 
  products, 
  dbUsers,
  onClose, 
  isDarkMode, 
  currentTab 
}: { 
  products: Product[], 
  dbUsers: any[],
  onClose: () => void, 
  isDarkMode: boolean, 
  currentTab: Tab 
}) {
  const [stats, setStats] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState<'today' | 'week' | 'month' | 'all' | 'custom'>('today');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [filterStartTime, setFilterStartTime] = useState('');
  const [filterEndTime, setFilterEndTime] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [operatorFilter, setOperatorFilter] = useState('all');
  const [viewMode, setViewMode] = useState<'dashboard' | 'table'>('dashboard');
  const [leadTimeFilter, setLeadTimeFilter] = useState<'all' | 'fast' | 'slow'>('all');
  const [paretoGroup, setParetoGroup] = useState<'ref' | 'description'>('ref');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState<string>('');
  const [selectedProblem, setSelectedProblem] = useState<{ name: string; items: any[] } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    isDanger?: boolean;
    confirmText?: string;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} });

  const handleUpdateQuantity = async (id: string, newQty: number) => {
    if (newQty <= 0) return;
    try {
      await updateDoc(doc(db, 'production_stats', id), {
        quantity: newQty
      });
      setEditingId(null);
    } catch (error) {
      console.error("Error updating quantity:", error);
      alert("Erro ao atualizar quantidade.");
    }
  };

  const handleDeleteStat = async (id: string, ref: string) => {
    setConfirmDialog({
      isOpen: true,
      title: 'Excluir Registro',
      message: `Tem certeza que deseja excluir o registro de estatística do item ${ref}?`,
      isDanger: true,
      confirmText: 'Excluir',
      onConfirm: async () => {
        try {
          await deleteDoc(doc(db, 'production_stats', id));
          setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        } catch (error) {
          console.error("Error deleting stat:", error);
          alert("Erro ao excluir registro.");
        }
      }
    });
  };

  useEffect(() => {
    setLoading(true);
    let q = collection(db, 'production_stats') as any;
    
    const now = new Date();
    let startDate = new Date(0); // default to 'all'

    if (timeframe === 'today') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    } else if (timeframe === 'week') {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (timeframe === 'month') {
      startDate = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate());
    } else if (timeframe === 'custom' && customStartDate) {
      startDate = new Date(`${customStartDate}T00:00:00`);
    } else if (timeframe === 'all') {
      // Otimização: se for 'all', vamos limitar aos últimos 60 dias para não carregar demais, 
      // mas se o usuário quiser TUDO mesmo, podemos deixar ou colocar um aviso.
      // O usuário pediu padrão 30 dias para evitar lentidão.
      // Vamos assumir que 'all' agora significa 'last 60' ou similar se não houver filtro.
      startDate = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
    }

    if (timeframe !== 'all' || startDate.getTime() > 0) {
      q = query(q, where('movedAt', '>=', startDate.getTime()), orderBy('movedAt', 'desc'), limit(1000));
      if (timeframe === 'custom' && customEndDate) {
        const endDate = new Date(`${customEndDate}T23:59:59`);
        q = query(q, where('movedAt', '<=', endDate.getTime()));
      }
    } else {
      q = query(q, orderBy('movedAt', 'desc'), limit(500));
    }

    const unsubscribe = onSnapshot(q, (snapshot: any) => {
      const items: any[] = [];
      snapshot.forEach((doc: any) => items.push({ id: doc.id, ...doc.data() }));
      items.sort((a, b) => b.movedAt - a.movedAt);
      setStats(items);
      setLoading(false);
    }, (error: any) => {
      handleFirestoreError(error, OperationType.LIST, 'production_stats');
      setLoading(false);
    });
    return () => unsubscribe();
  }, [timeframe, customStartDate, customEndDate]);

  // Filtering
  const filteredStats = useMemo(() => {
    return stats.filter(s => {
      // Time of day filter
      if (filterStartTime || filterEndTime) {
        const d = new Date(s.movedAt);
        const hours = d.getHours().toString().padStart(2, '0');
        const minutes = d.getMinutes().toString().padStart(2, '0');
        const timeStr = `${hours}:${minutes}`;
        
        if (filterStartTime && timeStr < filterStartTime) return false;
        if (filterEndTime && timeStr > filterEndTime) return false;
      }

      // Search
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        const matchesRef = s.ref?.toLowerCase().includes(term);
        const matchesDesc = s.description?.toLowerCase().includes(term);
        if (!matchesRef && !matchesDesc) return false;
      }
      // Lead Time
      if (leadTimeFilter === 'fast') {
        if (!s.leadTimeMs || s.leadTimeMs > 2 * 60 * 60 * 1000) return false;
      } else if (leadTimeFilter === 'slow') {
        if (!s.leadTimeMs || s.leadTimeMs < 24 * 60 * 60 * 1000) return false;
      }
      
      // Operator
      if (operatorFilter !== 'all') {
        if ((s.terminalId || 'unknown') !== operatorFilter) return false;
      }

      return true;
    });
  }, [stats, searchTerm, leadTimeFilter, filterStartTime, filterEndTime, operatorFilter]);

  // Aggregations
  const totalProduced = useMemo(() => filteredStats.reduce((acc, s) => acc + s.quantity, 0), [filteredStats]);
  
  const avgLeadTimeHours = useMemo(() => {
    const validStats = filteredStats.filter(s => s.leadTimeMs);
    if (validStats.length === 0) return 0;
    const totalMs = validStats.reduce((acc, s) => acc + s.leadTimeMs, 0);
    return (totalMs / validStats.length) / (1000 * 60 * 60);
  }, [filteredStats]);

  const topItem = useMemo(() => {
    if (filteredStats.length === 0) return null;
    const counts: Record<string, { ref: string, qty: number }> = {};
    filteredStats.forEach(s => {
      if (!counts[s.ref]) counts[s.ref] = { ref: s.ref, qty: 0 };
      counts[s.ref].qty += s.quantity;
    });
    return Object.values(counts).sort((a, b) => b.qty - a.qty)[0];
  }, [filteredStats]);

  // New Aggregations
  const delayedItemsCount = useMemo(() => {
    const now = Date.now();
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    return products.filter(p => p.status === 'AGUARDANDO' && p.createdAt && (now - p.createdAt) > threeDaysMs).length;
  }, [products]);

  const bottleneckData = useMemo(() => {
    const counts = { AGUARDANDO: 0, EM_FALTA: 0, PROXIMA_SEMANA: 0, PRONTA: 0 };
    products.forEach(p => {
      if (counts[p.status] !== undefined) counts[p.status]++;
    });
    return [
      { name: 'Aguardando', value: counts.AGUARDANDO, color: '#d97706' }, // amber-600
      { name: 'Em Falta', value: counts.EM_FALTA, color: '#e11d48' }, // rose-600
      { name: 'Próx. Sem.', value: counts.PROXIMA_SEMANA, color: '#334155' }, // slate-700
      { name: 'Pronta', value: counts.PRONTA, color: '#059669' } // emerald-600
    ].filter(item => item.value > 0);
  }, [products]);

  const problemRanking = useMemo(() => {
    const categories = [
      { id: 'FALTA', terms: ['falta', 'faltando', 'faltou'], icon: AlertCircle, color: 'text-rose-500' },
      { id: 'ZEROU', terms: ['zerou', 'zero', '0'], icon: AlertTriangle, color: 'text-amber-500' },
      { id: 'URGENTE', terms: ['urgente', 'urg', 'prioridade'], icon: Zap, color: 'text-purple-500' },
      { id: 'CARTELA', terms: ['ct', 'cartela', 'erro'], icon: FileWarning, color: 'text-blue-500' }
    ];

    const results: Record<string, any[]> = { FALTA: [], ZEROU: [], URGENTE: [], CARTELA: [] };

    // Problems in production stats (historical)
    stats.forEach(s => {
      const obs = (s.obs || '').toLowerCase();
      categories.forEach(cat => {
        if (cat.terms.some(t => obs.includes(t))) {
          results[cat.id].push({ ...s, type: 'Histórico' });
        }
      });
    });

    // Problems in active board (real-time)
    products.forEach(p => {
      const obs = (p.obs || '').toLowerCase();
      categories.forEach(cat => {
        if (cat.terms.some(t => obs.includes(t))) {
          results[cat.id].push({ ...p, movedAt: p.createdAt || Date.now(), type: 'Ativo' });
        }
      });
    });

    return categories.map(cat => ({
      ...cat,
      count: results[cat.id].length,
      items: results[cat.id].sort((a, b) => (b.movedAt || 0) - (a.movedAt || 0))
    })).sort((a, b) => b.count - a.count);
  }, [stats, products]);

  const agingList = useMemo(() => {
    const now = Date.now();
    return products
      .filter(p => p.status !== 'PRONTA' && p.createdAt)
      .map(p => ({
        ...p,
        daysInSystem: Math.floor((now - (p.createdAt || 0)) / (1000 * 60 * 60 * 24))
      }))
      .sort((a, b) => b.daysInSystem - a.daysInSystem)
      .slice(0, 5);
  }, [products]);

  // Chart Data
  const chartDataByDay = useMemo(() => {
    const days: Record<string, number> = {};
    filteredStats.forEach(s => {
      if (!s.movedAt) return;
      try {
        const dateStr = new Date(s.movedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
        days[dateStr] = (days[dateStr] || 0) + (s.quantity || 0);
      } catch (e) {
        console.error("Invalid date:", s.movedAt);
      }
    });
    return Object.entries(days).map(([name, total]) => ({ name, total })).reverse();
  }, [filteredStats]);

  const chartDataByHour = useMemo(() => {
    const hours: Record<string, number> = {};
    filteredStats.forEach(s => {
      if (!s.movedAt) return;
      try {
        const hourStr = new Date(s.movedAt).getHours() + 'h';
        hours[hourStr] = (hours[hourStr] || 0) + (s.quantity || 0);
      } catch (e) {
        console.error("Invalid date:", s.movedAt);
      }
    });
    // Sort by hour numerically
    return Object.entries(hours)
      .map(([name, total]) => ({ name, total, hourNum: parseInt(name) }))
      .sort((a, b) => a.hourNum - b.hourNum);
  }, [filteredStats]);

  const paretoData = useMemo(() => {
    const counts: Record<string, number> = {};
    filteredStats.forEach(s => {
      const key = paretoGroup === 'ref' ? s.ref : s.description;
      counts[key] = (counts[key] || 0) + (s.quantity || 0);
    });

    const sorted = Object.entries(counts)
      .map(([name, quantity]) => ({ name, quantity }))
      .sort((a, b) => b.quantity - a.quantity);

    const total = sorted.reduce((acc, item) => acc + item.quantity, 0);

    let cumulative = 0;
    return sorted.map(item => {
      cumulative += item.quantity;
      const cumulativePercentage = total > 0 ? (cumulative / total) * 100 : 0;
      return {
        ...item,
        cumulativePercentage: Number(cumulativePercentage.toFixed(1))
      };
    });
  }, [filteredStats, paretoGroup]);

  const exportToExcel = () => {
    const data = filteredStats.map(s => {
      let dateStr = '--';
      let timeStr = '--';
      try {
        if (s.movedAt) {
          const d = new Date(s.movedAt);
          dateStr = d.toLocaleDateString('pt-BR');
          timeStr = d.toLocaleTimeString('pt-BR');
        }
      } catch (e) {}
      
      return {
        'Data': dateStr,
        'Hora': timeStr,
        'REF': s.ref || '',
        'Descrição': s.description || '',
        'Quantidade': s.quantity || 0,
        'Operador': s.terminalId || '--',
        'Tempo de Fila (Horas)': s.leadTimeMs ? Number((s.leadTimeMs / (1000 * 60 * 60)).toFixed(2)) : 0
      };
    });

    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Estatisticas");
    XLSX.writeFile(wb, `estatisticas_${timeframe}.xlsx`);
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
      <div className={cn(
        "rounded-2xl shadow-2xl border w-full max-w-6xl max-h-[95vh] flex flex-col animate-in fade-in zoom-in duration-200 transition-colors",
        isDarkMode ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-200"
      )}>
        
        {/* Header */}
        <div className={cn(
          "flex flex-col gap-4 p-6 border-b shrink-0 rounded-t-2xl transition-colors",
          isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
        )}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className={cn(
                "w-12 h-12 bg-blue-600 text-white rounded-xl flex items-center justify-center shadow-md transition-colors",
                isDarkMode ? "shadow-none" : "shadow-blue-200"
              )}>
                <BarChart3 className="w-6 h-6" />
              </div>
              <div>
                <h2 className={cn("text-2xl font-bold uppercase tracking-tight transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>Estatísticas de Produção</h2>
                <p className={cn("text-sm transition-colors", isDarkMode ? "text-slate-400" : "text-slate-500")}>Inteligência e histórico de itens finalizados</p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <div className={cn("flex p-1 rounded-lg transition-colors", isDarkMode ? "bg-slate-800" : "bg-slate-100")}>
                {(['dashboard', 'table'] as const).map(v => (
                  <button
                    key={v}
                    onClick={() => setViewMode(v)}
                    className={cn(
                      "px-4 py-1.5 text-sm font-medium rounded-md transition-all flex items-center gap-2",
                      viewMode === v 
                        ? (isDarkMode ? "bg-slate-700 text-blue-400 shadow-sm" : "bg-white text-blue-600 shadow-sm") 
                        : (isDarkMode ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-700")
                    )}
                  >
                    {v === 'dashboard' ? <><LayoutDashboard className="w-4 h-4"/> Dashboard</> : <><Table2 className="w-4 h-4"/> Tabela</>}
                  </button>
                ))}
              </div>
              <button 
                onClick={onClose} 
                className={cn(
                  "p-2 rounded-full transition-colors ml-2",
                  isDarkMode ? "text-slate-400 hover:text-slate-200 hover:bg-slate-800" : "text-slate-400 hover:text-slate-600 hover:bg-slate-100"
                )}
              >
                <X className="w-6 h-6" />
              </button>
            </div>
          </div>

          {/* Filters Bar */}
          <div className={cn(
            "flex flex-col gap-3 pt-4 border-t transition-colors",
            isDarkMode ? "border-slate-800" : "border-slate-100"
          )}>
            <div className="flex flex-wrap items-center gap-4">
              <div className={cn("flex p-1 rounded-lg transition-colors", isDarkMode ? "bg-slate-800" : "bg-slate-100")}>
                {(['today', 'week', 'month', 'all', 'custom'] as const).map(t => (
                  <button
                    key={t}
                    onClick={() => setTimeframe(t)}
                    className={cn(
                      "px-4 py-1.5 text-sm font-medium rounded-md transition-all",
                      timeframe === t 
                        ? (isDarkMode ? "bg-slate-700 text-blue-400 shadow-sm" : "bg-white text-blue-600 shadow-sm") 
                        : (isDarkMode ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-700")
                    )}
                  >
                    {t === 'today' ? 'Hoje' : t === 'week' ? '7 Dias' : t === 'month' ? '30 Dias' : t === 'all' ? 'Tudo' : 'Personalizado'}
                  </button>
                ))}
              </div>

              <div className="relative flex-1 min-w-[200px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  placeholder="Filtrar por REF ou Descrição..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className={cn(
                    "w-full pl-9 pr-4 py-2 border rounded-lg text-sm outline-none transition-all",
                    isDarkMode 
                      ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-500 focus:ring-2 focus:ring-blue-900 text-slate-200" 
                      : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-200 text-slate-700"
                  )}
                />
              </div>

              <select
                value={leadTimeFilter}
                onChange={(e) => setLeadTimeFilter(e.target.value as any)}
                className={cn(
                  "px-3 py-2 border rounded-lg text-sm outline-none transition-all cursor-pointer",
                  isDarkMode ? "bg-slate-800 border-slate-700 text-slate-200 focus:ring-emerald-900" : "bg-slate-50 border-slate-200 text-slate-700 focus:ring-blue-200"
                )}
              >
                <option value="all">Todos os Tempos (Lead Time)</option>
                <option value="fast">Rápidos (&lt; 2h)</option>
                <option value="slow">Lentos (&gt; 24h)</option>
              </select>

              <select
                value={operatorFilter}
                onChange={(e) => setOperatorFilter(e.target.value)}
                className={cn(
                  "px-3 py-2 border rounded-lg text-sm outline-none transition-all cursor-pointer max-w-[200px]",
                  isDarkMode ? "bg-slate-800 border-slate-700 text-slate-200 focus:ring-emerald-900" : "bg-slate-50 border-slate-200 text-slate-700 focus:ring-blue-200"
                )}
              >
                <option value="all">Todos os Operadores</option>
                <option value="unknown">Desconhecido/Nenhum</option>
                {Array.from(new Set(stats.map(s => s.terminalId).filter(Boolean))).sort().map(op => (
                  <option key={op} value={op as string}>{op}</option>
                ))}
              </select>

              <button 
                onClick={exportToExcel}
                disabled={filteredStats.length === 0}
                className={cn(
                  "flex items-center gap-2 px-4 py-2 font-bold rounded-lg transition-colors disabled:opacity-50",
                  isDarkMode ? "bg-emerald-900/30 text-emerald-400 hover:bg-emerald-900/50" : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                )}
              >
                <Download className="w-4 h-4" /> Exportar Excel (.xlsx)
              </button>
            </div>

            {/* Custom Filters Row */}
            <div className={cn(
              "flex flex-wrap items-center gap-4 p-3 rounded-lg border transition-colors",
              isDarkMode ? "bg-slate-800/50 border-slate-800" : "bg-slate-50 border-slate-100"
            )}>
              {timeframe === 'custom' && (
                <div className="flex items-center gap-2">
                  <span className={cn("text-sm font-medium", isDarkMode ? "text-slate-400" : "text-slate-600")}>Período:</span>
                  <input
                    type="date"
                    value={customStartDate}
                    onChange={(e) => setCustomStartDate(e.target.value)}
                    className={cn(
                       "px-2 py-1.5 text-sm border rounded-md outline-none",
                       isDarkMode ? "bg-slate-700 border-slate-600 text-slate-200" : "bg-white border-slate-200 text-slate-700"
                    )}
                  />
                  <span className={cn(isDarkMode ? "text-slate-500" : "text-slate-400")}>até</span>
                  <input
                    type="date"
                    value={customEndDate}
                    onChange={(e) => setCustomEndDate(e.target.value)}
                    className={cn(
                       "px-2 py-1.5 text-sm border rounded-md outline-none",
                       isDarkMode ? "bg-slate-700 border-slate-600 text-slate-200" : "bg-white border-slate-200 text-slate-700"
                    )}
                  />
                </div>
              )}
              
              <div className="flex items-center gap-2 ml-auto">
                <span className={cn("text-sm font-medium", isDarkMode ? "text-slate-400" : "text-slate-600")}>Filtrar Horário (Turno):</span>
                <input
                  type="time"
                  value={filterStartTime}
                  onChange={(e) => setFilterStartTime(e.target.value)}
                  className={cn(
                     "px-2 py-1.5 text-sm border rounded-md outline-none",
                     isDarkMode ? "bg-slate-700 border-slate-600 text-slate-200" : "bg-white border-slate-200 text-slate-700"
                  )}
                />
                <span className={cn(isDarkMode ? "text-slate-500" : "text-slate-400")}>até</span>
                <input
                  type="time"
                  value={filterEndTime}
                  onChange={(e) => setFilterEndTime(e.target.value)}
                  className={cn(
                     "px-2 py-1.5 text-sm border rounded-md outline-none",
                     isDarkMode ? "bg-slate-700 border-slate-600 text-slate-200" : "bg-white border-slate-200 text-slate-700"
                  )}
                />
                {(filterStartTime || filterEndTime) && (
                  <button 
                    onClick={() => { setFilterStartTime(''); setFilterEndTime(''); }}
                    className="text-xs text-rose-500 hover:text-rose-700 font-medium ml-1"
                  >
                    Limpar
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 custom-scrollbar transition-colors">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-64 text-slate-400">
              <Loader2 className="w-10 h-10 animate-spin mb-4 text-blue-500" />
              <p className="font-medium uppercase tracking-widest text-xs">Processando dados...</p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Big Numbers Dashboard */}
              {viewMode === 'dashboard' ? (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                    <div className={cn(
                      "p-5 rounded-xl border shadow-sm flex items-center gap-4 transition-colors",
                      isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                    )}>
                      <div className={cn(
                        "w-12 h-12 rounded-full flex items-center justify-center shrink-0 transition-colors",
                        isDarkMode ? "bg-blue-900/30 text-blue-400" : "bg-blue-50 text-blue-600"
                      )}>
                        <CheckCircle2 className="w-6 h-6" />
                      </div>
                      <div>
                        <p className={cn("text-sm font-bold uppercase tracking-wider transition-colors", isDarkMode ? "text-slate-500" : "text-slate-500")}>Total Produzido</p>
                        <p className={cn("text-3xl font-black transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>{totalProduced}</p>
                      </div>
                    </div>
                    
                    <div className={cn(
                      "p-5 rounded-xl border shadow-sm flex items-center gap-4 transition-colors",
                      isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                    )}>
                      <div className={cn(
                        "w-12 h-12 rounded-full flex items-center justify-center shrink-0 transition-colors",
                        isDarkMode ? "bg-amber-900/30 text-amber-400" : "bg-amber-50 text-amber-600"
                      )}>
                        <Clock className="w-6 h-6" />
                      </div>
                      <div>
                        <p className={cn("text-sm font-bold uppercase tracking-wider transition-colors", isDarkMode ? "text-slate-500" : "text-slate-500")}>Lead Time Médio</p>
                        <p className={cn("text-3xl font-black transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>
                          {avgLeadTimeHours > 0 ? `${(avgLeadTimeHours / 24).toFixed(1)}d` : '--'}
                        </p>
                      </div>
                    </div>

                    <div className={cn(
                      "p-5 rounded-xl border shadow-sm flex items-center gap-4 transition-colors",
                      isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                    )}>
                      <div className={cn(
                        "w-12 h-12 rounded-full flex items-center justify-center shrink-0 transition-colors",
                        isDarkMode ? "bg-purple-900/30 text-purple-400" : "bg-purple-50 text-purple-600"
                      )}>
                        <Award className="w-6 h-6" />
                      </div>
                      <div className="min-w-0">
                        <p className={cn("text-sm font-bold uppercase tracking-wider transition-colors", isDarkMode ? "text-slate-500" : "text-slate-500")}>Top Item</p>
                        {topItem ? (
                          <div className="truncate">
                            <span className={cn("text-xl font-black transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>{topItem.ref}</span>
                            <span className={cn("text-sm ml-2 transition-colors", isDarkMode ? "text-slate-400" : "text-slate-500")}>({topItem.qty} un)</span>
                          </div>
                        ) : (
                          <p className={cn("text-xl font-black transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>--</p>
                        )}
                      </div>
                    </div>

                    <div className={cn(
                      "p-5 rounded-xl border shadow-sm flex items-center gap-4 transition-colors",
                      isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                    )}>
                      <div className={cn(
                        "w-12 h-12 rounded-full flex items-center justify-center shrink-0 transition-colors",
                        isDarkMode ? "bg-red-900/30 text-red-400" : "bg-red-50 text-red-600"
                      )}>
                        <AlertTriangle className="w-6 h-6" />
                      </div>
                      <div>
                        <p className={cn("text-sm font-bold uppercase tracking-wider transition-colors", isDarkMode ? "text-slate-500" : "text-slate-500")}>Atrasados {'>'} 3d</p>
                        <p className={cn("text-3xl font-black transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>{delayedItemsCount}</p>
                      </div>
                    </div>
                  </div>

                  {/* Charts Section */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {(timeframe === 'week' || timeframe === 'month' || timeframe === 'all') && chartDataByDay.length > 0 && (
                      <div className={cn(
                        "p-5 rounded-xl border shadow-sm transition-colors",
                        isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                      )}>
                        <h3 className={cn("text-sm font-bold uppercase tracking-wider mb-6 flex items-center gap-2", isDarkMode ? "text-slate-100" : "text-slate-700")}>
                          <Calendar className={cn("w-4 h-4", isDarkMode ? "text-slate-500" : "text-slate-400")} /> Produção por Dia (Vazão)
                        </h3>
                        <div className="h-64">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={chartDataByDay}>
                              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDarkMode ? "#1e293b" : "#e2e8f0"} />
                              <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fill: isDarkMode ? '#94a3b8' : '#64748b', fontSize: 12}} dy={10} />
                              <YAxis axisLine={false} tickLine={false} tick={{fill: isDarkMode ? '#94a3b8' : '#64748b', fontSize: 12}} />
                              <RechartsTooltip 
                                cursor={{fill: isDarkMode ? '#1e293b' : '#f1f5f9'}}
                                contentStyle={{borderRadius: '8px', border: 'none', backgroundColor: isDarkMode ? '#0f172a' : '#ffffff', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)', color: isDarkMode ? '#f1f5f9' : '#1e293b'}}
                                itemStyle={{color: isDarkMode ? '#f1f5f9' : '#1e293b'}}
                              />
                              <Bar dataKey="total" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    )}

                    <div className={cn(
                      "p-5 rounded-xl border shadow-sm transition-colors",
                      isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                    )}>
                      <h3 className={cn("text-sm font-bold uppercase tracking-wider mb-6 flex items-center gap-2", isDarkMode ? "text-slate-100" : "text-slate-700")}>
                        <PieChart className={cn("w-4 h-4", isDarkMode ? "text-slate-500" : "text-slate-400")} /> Gargalos (Status Atual)
                      </h3>
                      <div className="h-64">
                        <ResponsiveContainer width="100%" height="100%">
                          <RechartsPieChart>
                            <Pie
                              data={bottleneckData}
                              cx="50%"
                              cy="50%"
                              innerRadius={60}
                              outerRadius={80}
                              paddingAngle={5}
                              dataKey="value"
                              label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                            >
                              {bottleneckData.map((entry, index) => (
                                <Cell key={`cell-${index}`} fill={entry.color} />
                              ))}
                            </Pie>
                            <RechartsTooltip 
                                contentStyle={{borderRadius: '8px', border: 'none', backgroundColor: isDarkMode ? '#0f172a' : '#ffffff', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)', color: isDarkMode ? '#f1f5f9' : '#1e293b'}}
                                itemStyle={{color: isDarkMode ? '#f1f5f9' : '#1e293b'}}
                            />
                          </RechartsPieChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  </div>

                  {/* Problems & Aging Section */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className={cn(
                      "p-5 rounded-xl border shadow-sm transition-colors",
                      isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                    )}>
                      <h3 className={cn("text-sm font-bold uppercase tracking-wider mb-6 flex items-center gap-2", isDarkMode ? "text-slate-100" : "text-slate-700")}>
                        <AlertTriangle className={cn("w-4 h-4", isDarkMode ? "text-slate-500" : "text-slate-400")} /> Ranking de Problemas (Histórico + Ativo)
                      </h3>
                      <div className="space-y-4">
                        {problemRanking.map((prob) => (
                          <button
                            key={prob.id}
                            onClick={() => setSelectedProblem({ name: prob.id, items: prob.items })}
                            className={cn(
                              "w-full flex items-center justify-between p-3 rounded-xl transition-all group border border-transparent",
                              isDarkMode ? "hover:bg-slate-800 hover:border-slate-700" : "hover:bg-slate-50 hover:border-slate-200"
                            )}
                          >
                            <div className="flex items-center gap-3">
                              <div className={cn("p-2 rounded-lg transition-colors bg-opacity-10", prob.color.replace('text', 'bg'))}>
                                <prob.icon className={cn("w-4 h-4", prob.color)} />
                              </div>
                              <span className={cn("text-sm font-semibold transition-colors uppercase", isDarkMode ? "text-slate-300 group-hover:text-slate-100" : "text-slate-600 group-hover:text-slate-900")}>{prob.id}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className={cn(
                                "px-2.5 py-0.5 rounded-full text-xs font-bold transition-colors",
                                isDarkMode ? "bg-slate-800 text-slate-300" : "bg-slate-100 text-slate-600"
                              )}>
                                {prob.count}x
                              </span>
                              <ChevronRight className="w-4 h-4 text-slate-400 opacity-0 group-hover:opacity-100 transition-all transform group-hover:translate-x-1" />
                            </div>
                          </button>
                        ))}
                        {problemRanking.every(p => p.count === 0) && (
                          <p className={cn("text-sm text-center py-4", isDarkMode ? "text-slate-400" : "text-slate-500")}>Nenhum problema registrado no período.</p>
                        )}
                      </div>
                    </div>

                    <div className={cn(
                      "p-5 rounded-xl border shadow-sm transition-colors",
                      isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                    )}>
                      <h3 className={cn("text-sm font-bold uppercase tracking-wider mb-6 flex items-center gap-2", isDarkMode ? "text-slate-100" : "text-slate-700")}>
                        <Clock className={cn("w-4 h-4", isDarkMode ? "text-slate-500" : "text-slate-400")} /> Aging (Itens mais antigos)
                      </h3>
                      <div className="space-y-3">
                        {agingList.map((item, idx) => (
                          <div key={item.id} className={cn(
                            "flex items-center justify-between p-2 rounded-lg transition-colors border border-transparent",
                            isDarkMode ? "hover:bg-slate-800 hover:border-slate-700" : "hover:bg-slate-50 hover:border-slate-100"
                          )}>
                            <div className="flex flex-col min-w-0">
                              <span className={cn("text-sm font-bold truncate", isDarkMode ? "text-slate-100" : "text-slate-800")}>{item.ref}</span>
                              <span className={cn("text-xs truncate", isDarkMode ? "text-slate-400" : "text-slate-500")}>{item.description}</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className={cn(
                                "text-xs font-bold px-2 py-1 rounded",
                                item.daysInSystem > 3 
                                  ? (isDarkMode ? "bg-red-900/40 text-red-400" : "bg-red-100 text-red-700") 
                                  : (isDarkMode ? "bg-amber-900/40 text-amber-400" : "bg-amber-100 text-amber-700")
                              )}>
                                {item.daysInSystem} dias
                              </span>
                            </div>
                          </div>
                        ))}
                        {agingList.length === 0 && (
                          <p className={cn("text-sm text-center py-4", isDarkMode ? "text-slate-400" : "text-slate-500")}>Nenhum item pendente.</p>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Pareto Chart Section */}
                  {paretoData.length > 0 && (
                    <div className={cn(
                      "p-5 rounded-xl border shadow-sm transition-colors",
                      isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                    )}>
                      <div className="flex items-center justify-between mb-6">
                        <div>
                          <h3 className={cn("text-sm font-bold uppercase tracking-wider flex items-center gap-2", isDarkMode ? "text-slate-100" : "text-slate-700")}>
                            <PieChart className={cn("w-4 h-4", isDarkMode ? "text-slate-500" : "text-slate-400")} /> Curva ABC / Pareto
                          </h3>
                          <p className={cn("text-xs mt-1", isDarkMode ? "text-slate-400" : "text-slate-500")}>Distribuição de volume por item. A linha indica o percentual acumulado (Regra 80/20).</p>
                        </div>
                        <div className={cn("flex items-center gap-2 p-1 rounded-lg", isDarkMode ? "bg-slate-800" : "bg-slate-100")}>
                          <button
                            onClick={() => setParetoGroup('ref')}
                            className={cn(
                              "px-3 py-1 text-xs font-bold rounded-md transition-all",
                              paretoGroup === 'ref' 
                                ? (isDarkMode ? "bg-slate-700 text-blue-400 shadow-sm" : "bg-white text-blue-600 shadow-sm") 
                                : (isDarkMode ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-700")
                            )}
                          >
                            Por REF
                          </button>
                          <button
                            onClick={() => setParetoGroup('description')}
                            className={cn(
                              "px-3 py-1 text-xs font-bold rounded-md transition-all",
                              paretoGroup === 'description' 
                                ? (isDarkMode ? "bg-slate-700 text-blue-400 shadow-sm" : "bg-white text-blue-600 shadow-sm") 
                                : (isDarkMode ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-700")
                            )}
                          >
                            Por Descrição
                          </button>
                        </div>
                      </div>
                      <div className="h-96 overflow-y-auto pr-2 custom-scrollbar">
                        <div style={{ height: Math.max(384, paretoData.length * 40) }}>
                          <ResponsiveContainer width="100%" height="100%">
                            <ComposedChart layout="vertical" data={paretoData} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
                              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke={isDarkMode ? "#1e293b" : "#e2e8f0"} />
                              <XAxis type="number" xAxisId="bottom" axisLine={false} tickLine={false} tick={{fill: isDarkMode ? '#94a3b8' : '#64748b', fontSize: 12}} />
                              <XAxis type="number" xAxisId="top" orientation="top" axisLine={false} tickLine={false} tick={{fill: isDarkMode ? '#94a3b8' : '#64748b', fontSize: 12}} tickFormatter={(val) => `${val}%`} />
                              <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{fill: isDarkMode ? '#94a3b8' : '#64748b', fontSize: 12}} width={100} />
                              <RechartsTooltip 
                                contentStyle={{borderRadius: '8px', border: 'none', backgroundColor: isDarkMode ? '#0f172a' : '#ffffff', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)', color: isDarkMode ? '#f1f5f9' : '#1e293b'}}
                                itemStyle={{color: isDarkMode ? '#f1f5f9' : '#1e293b'}}
                                formatter={(value: number, name: string) => [name === 'cumulativePercentage' ? `${value}%` : value, name === 'cumulativePercentage' ? '% Acumulado' : 'Quantidade']}
                              />
                              <Bar xAxisId="bottom" dataKey="quantity" fill="#8b5cf6" radius={[0, 4, 4, 0]} maxBarSize={40} />
                              <Line xAxisId="top" type="monotone" dataKey="cumulativePercentage" stroke="#f59e0b" strokeWidth={3} dot={{r: 4, fill: '#f59e0b', strokeWidth: 2, stroke: '#fff'}} activeDot={{r: 6}} />
                            </ComposedChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Recent Activity Section */}
                  <div className={cn(
                    "rounded-xl border shadow-sm overflow-hidden mt-6 transition-colors",
                    isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                  )}>
                    <div className={cn(
                      "px-5 py-4 border-b flex items-center justify-between",
                      isDarkMode ? "border-slate-800 bg-slate-800/50" : "border-slate-100 bg-slate-50/50"
                    )}>
                      <h3 className={cn("text-sm font-bold uppercase tracking-wider flex items-center gap-2", isDarkMode ? "text-slate-100" : "text-slate-700")}>
                        <List className={cn("w-4 h-4", isDarkMode ? "text-slate-500" : "text-slate-400")} /> Últimos Registros
                      </h3>
                      <button 
                        onClick={() => setViewMode('table')}
                        className={cn("text-xs font-bold transition-colors", isDarkMode ? "text-blue-400 hover:text-blue-300" : "text-blue-600 hover:text-blue-700")}
                      >
                        Ver Todos
                      </button>
                    </div>
                    <div className={cn("divide-y transition-colors", isDarkMode ? "divide-slate-800" : "divide-slate-100")}>
                      {filteredStats.slice(0, 5).map(stat => {
                        let dateStr = '--';
                        try {
                          if (stat.movedAt) dateStr = new Date(stat.movedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
                        } catch (e) {}
                        
                        return (
                          <div key={stat.id} className={cn(
                            "p-4 flex items-center justify-between transition-colors",
                            isDarkMode ? "hover:bg-slate-800/30" : "hover:bg-slate-50/50"
                          )}>
                            <div className="flex items-center gap-4">
                              <div className={cn(
                                "w-10 h-10 rounded-full flex items-center justify-center shrink-0",
                                isDarkMode ? "bg-emerald-900/30 text-emerald-400" : "bg-emerald-50 text-emerald-500"
                              )}>
                                <CheckCircle2 className="w-5 h-5" />
                              </div>
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className={cn(
                                    "font-mono text-xs font-bold px-2 py-0.5 rounded border transition-colors",
                                    isDarkMode ? "bg-slate-800 text-slate-300 border-slate-700" : "bg-slate-100 text-slate-700 border-slate-200"
                                  )}>{stat.ref}</span>
                                  <span className={cn("text-sm font-medium", isDarkMode ? "text-slate-100" : "text-slate-800")}>{stat.description}</span>
                                </div>
                                <div className={cn("text-xs mt-1", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                                  {dateStr} • Lead time: {stat.leadTimeMs ? `${(stat.leadTimeMs / (1000 * 60 * 60)).toFixed(1)}h` : '--'}
                                </div>
                              </div>
                            </div>
                            
                            <div className="flex items-center gap-3">
                              {editingId === stat.id ? (
                                <div className="flex items-center gap-2">
                                  <input
                                    type="number"
                                    autoFocus
                                    value={editValue}
                                    onChange={(e) => setEditValue(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') handleUpdateQuantity(stat.id, parseInt(editValue));
                                      if (e.key === 'Escape') setEditingId(null);
                                    }}
                                    className={cn(
                                      "w-16 px-2 py-1 text-xs rounded outline-none border transition-all",
                                      isDarkMode ? "bg-slate-800 text-slate-100 border-blue-700 focus:ring-blue-900" : "bg-white text-slate-900 border-blue-300 focus:ring-blue-100"
                                    )}
                                  />
                                  <button 
                                    onClick={() => handleUpdateQuantity(stat.id, parseInt(editValue))}
                                    className={cn("p-1 transition-colors", isDarkMode ? "text-emerald-400 hover:bg-emerald-900/30" : "text-emerald-600 hover:bg-emerald-50")}
                                  >
                                    <CheckCircle2 className="w-4 h-4" />
                                  </button>
                                  <button 
                                    onClick={() => setEditingId(null)}
                                    className={cn("p-1 transition-colors", isDarkMode ? "text-slate-400 hover:bg-slate-800" : "text-slate-400 hover:bg-slate-50")}
                                  >
                                    <X className="w-4 h-4" />
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <span className={cn("text-lg font-black", isDarkMode ? "text-emerald-400" : "text-emerald-600")}>+{stat.quantity}</span>
                                  <button 
                                    onClick={() => {
                                      setEditingId(stat.id);
                                      setEditValue(stat.quantity.toString());
                                    }}
                                    className={cn(
                                      "p-1.5 rounded transition-all",
                                      isDarkMode ? "text-slate-500 hover:text-blue-400 hover:bg-blue-900/30" : "text-slate-400 hover:text-blue-600 hover:bg-blue-50"
                                    )}
                                    title="Editar Quantidade"
                                  >
                                    <Edit2 className="w-4 h-4" />
                                  </button>
                                  <button 
                                    onClick={() => handleDeleteStat(stat.id, stat.ref)}
                                    className={cn(
                                      "p-1.5 rounded transition-all",
                                      isDarkMode ? "text-slate-500 hover:text-rose-400 hover:bg-rose-900/30" : "text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                    )}
                                    title="Excluir Registro"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      {filteredStats.length === 0 && (
                        <div className="p-8 text-center text-slate-500 text-sm">
                          Nenhum registro encontrado neste período.
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                /* Table Section */
                <div className={cn(
                  "rounded-xl border shadow-sm overflow-hidden transition-colors",
                  isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                )}>
                  <div className={cn(
                    "px-5 py-4 border-b transition-colors",
                    isDarkMode ? "border-slate-800 bg-slate-800/50" : "border-slate-200 bg-slate-50/50"
                  )}>
                    <h3 className={cn("text-sm font-bold uppercase tracking-wider", isDarkMode ? "text-slate-100" : "text-slate-700")}>Registros Detalhados ({filteredStats.length})</h3>
                  </div>
                  {filteredStats.length === 0 ? (
                    <div className={cn("p-8 text-center text-sm", isDarkMode ? "text-slate-400" : "text-slate-500")}>Nenhum registro encontrado para este filtro.</div>
                  ) : (
                    <div className="overflow-x-auto max-h-[600px] custom-scrollbar">
                      <table className="w-full text-left border-collapse">
                        <thead className={cn("sticky top-0 z-10 shadow-sm transition-colors", isDarkMode ? "bg-slate-800" : "bg-slate-50")}>
                          <tr className={cn("border-b transition-colors", isDarkMode ? "border-slate-700" : "border-slate-200")}>
                            <th className={cn("py-3 px-5 text-xs font-bold uppercase tracking-wider", isDarkMode ? "text-slate-400" : "text-slate-500")}>Data/Hora</th>
                            <th className={cn("py-3 px-5 text-xs font-bold uppercase tracking-wider", isDarkMode ? "text-slate-400" : "text-slate-500")}>REF</th>
                            <th className={cn("py-3 px-5 text-xs font-bold uppercase tracking-wider", isDarkMode ? "text-slate-400" : "text-slate-500")}>Descrição</th>
                            <th className={cn("py-3 px-5 text-xs font-bold uppercase tracking-wider", isDarkMode ? "text-slate-400" : "text-slate-500")}>Operador</th>
                            <th className={cn("py-3 px-5 text-xs font-bold uppercase tracking-wider text-right", isDarkMode ? "text-slate-400" : "text-slate-500")}>Fila (Lead Time)</th>
                            <th className={cn("py-3 px-5 text-xs font-bold uppercase tracking-wider text-right", isDarkMode ? "text-slate-400" : "text-slate-500")}>Qtd</th>
                          </tr>
                        </thead>
                        <tbody className={cn("divide-y transition-colors", isDarkMode ? "divide-slate-800" : "divide-slate-100")}>
                          {filteredStats.map(stat => {
                            let dateStr = '--';
                            try {
                              if (stat.movedAt) dateStr = new Date(stat.movedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
                            } catch (e) {}
                            
                            return (
                              <tr key={stat.id} className={cn("transition-colors", isDarkMode ? "hover:bg-slate-800/50" : "hover:bg-slate-50/80")}>
                                <td className={cn("py-3 px-5 text-sm whitespace-nowrap transition-colors", isDarkMode ? "text-slate-400" : "text-slate-600")}>
                                  {dateStr}
                                </td>
                                <td className="py-3 px-5">
                                  <span className={cn(
                                    "font-mono text-xs font-bold px-2 py-1 rounded border transition-colors",
                                    isDarkMode ? "bg-slate-800 text-slate-300 border-slate-700" : "bg-slate-100 text-slate-700 border-slate-200"
                                  )}>{stat.ref}</span>
                                </td>
                                <td className={cn("py-3 px-5 text-sm font-medium transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>{stat.description}</td>
                                <td className={cn("py-3 px-5 text-sm transition-colors", isDarkMode ? "text-blue-400" : "text-blue-600")}>
                                  {stat.terminalId || '--'}
                                </td>
                                <td className={cn("py-3 px-5 text-sm text-right transition-colors", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                                  {stat.leadTimeMs ? `${(stat.leadTimeMs / (1000 * 60 * 60)).toFixed(1)}h` : '--'}
                                </td>
                                <td className={cn("py-3 px-5 text-sm font-black text-right transition-colors", isDarkMode ? "text-slate-100" : "text-slate-900")}>
                                  {editingId === stat.id ? (
                                    <div className="flex items-center justify-end gap-2">
                                      <input
                                        type="number"
                                        autoFocus
                                        value={editValue}
                                        onChange={(e) => setEditValue(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') handleUpdateQuantity(stat.id, parseInt(editValue));
                                          if (e.key === 'Escape') setEditingId(null);
                                        }}
                                        className={cn(
                                          "w-16 px-2 py-1 text-xs rounded outline-none border focus:ring-2 transition-all",
                                          isDarkMode 
                                            ? "bg-slate-800 text-slate-100 border-blue-700 focus:ring-blue-900" 
                                            : "bg-white text-slate-900 border-blue-300 focus:ring-blue-100"
                                        )}
                                      />
                                      <button 
                                        onClick={() => handleUpdateQuantity(stat.id, parseInt(editValue))}
                                        className={cn("p-1 rounded transition-colors", isDarkMode ? "text-emerald-400 hover:bg-emerald-900/30" : "text-emerald-600 hover:bg-emerald-50")}
                                      >
                                        <CheckCircle2 className="w-4 h-4" />
                                      </button>
                                      <button 
                                        onClick={() => setEditingId(null)}
                                        className={cn("p-1 rounded transition-colors", isDarkMode ? "text-slate-400 hover:bg-slate-800" : "text-slate-400 hover:bg-slate-50")}
                                      >
                                        <X className="w-4 h-4" />
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="flex items-center justify-end gap-2 group/qty">
                                      <span className={isDarkMode ? "text-emerald-400" : "text-emerald-600"}>+{stat.quantity}</span>
                                      <button 
                                        onClick={() => {
                                          setEditingId(stat.id);
                                          setEditValue(stat.quantity.toString());
                                        }}
                                        className={cn(
                                          "p-1 rounded transition-all",
                                          isDarkMode ? "text-slate-500 hover:text-blue-400 hover:bg-blue-900/30" : "text-slate-400 hover:text-blue-600 hover:bg-blue-50"
                                        )}
                                        title="Editar Quantidade"
                                      >
                                        <Edit2 className="w-3.5 h-3.5" />
                                      </button>
                                      <button 
                                        onClick={() => handleDeleteStat(stat.id, stat.ref)}
                                        className={cn(
                                          "p-1 rounded transition-all",
                                          isDarkMode ? "text-slate-500 hover:text-rose-400 hover:bg-rose-900/30" : "text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                        )}
                                        title="Excluir Registro"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
          
        {/* Problem Details Modal */}
        {selectedProblem && (
          <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-[201] p-6 animate-in fade-in duration-200">
            <div className={cn(
              "rounded-2xl shadow-2xl border w-full max-w-4xl max-h-[80vh] flex flex-col overflow-hidden",
              isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            )}>
              <div className={cn("p-4 border-b flex items-center justify-between transition-colors", isDarkMode ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-100")}>
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-rose-500/10 rounded-lg">
                    <AlertTriangle className="w-5 h-5 text-rose-500" />
                  </div>
                  <h3 className={cn("font-bold text-lg", isDarkMode ? "text-white" : "text-slate-800")}>
                    Detalhes do Problema: <span className="text-rose-500">{selectedProblem.name}</span>
                  </h3>
                </div>
                <button onClick={() => setSelectedProblem(null)} className={cn("p-2 rounded-lg transition-colors", isDarkMode ? "hover:bg-slate-800 text-slate-400 hover:text-white" : "hover:bg-slate-200 text-slate-500 hover:text-slate-800")}>
                  <X className="w-5 h-5" />
                </button>
              </div>
              
              <div className={cn("flex-1 overflow-auto p-4 transition-colors", isDarkMode ? "bg-slate-950" : "bg-white")}>
                <div className="grid grid-cols-1 gap-3">
                  {selectedProblem.items.map((item, idx) => (
                    <div key={idx} className={cn(
                      "p-4 rounded-xl border flex flex-col gap-2 transition-all",
                      isDarkMode ? "bg-slate-900/50 border-slate-800 hover:bg-slate-800/50" : "bg-slate-50 border-slate-200 hover:bg-slate-100"
                    )}>
                      <div className="flex justify-between items-start">
                        <div>
                          <span className={cn("text-[10px] font-bold px-2 py-0.5 rounded uppercase mb-1 inline-block", item.type === 'Histórico' ? (isDarkMode ? "bg-slate-800 text-slate-400" : "bg-slate-200 text-slate-600") : (isDarkMode ? "bg-emerald-900/30 text-emerald-400" : "bg-emerald-100 text-emerald-700"))}>
                            {item.type}
                          </span>
                          <p className={cn("text-base font-bold", isDarkMode ? "text-white" : "text-slate-800")}>{item.ref}</p>
                          <p className={cn("text-xs opacity-70", isDarkMode ? "text-slate-400" : "text-slate-500")}>{item.description}</p>
                        </div>
                        <div className="text-right">
                          <p className={cn("text-xs font-medium", isDarkMode ? "text-slate-400" : "text-slate-600")}>
                            {new Date(item.movedAt || item.createdAt).toLocaleDateString()} {new Date(item.movedAt || item.createdAt).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}
                          </p>
                          <p className={cn("text-[10px] font-mono mt-1 px-2 py-0.5 rounded transition-colors", isDarkMode ? "bg-blue-900/30 text-blue-400" : "bg-blue-50 text-blue-600")}>
                            Terminal: {item.terminalId || 'N/A'}
                          </p>
                        </div>
                      </div>
                      <div className={cn("p-3 rounded-lg text-sm italic transition-colors", isDarkMode ? "bg-slate-800 text-slate-300" : "bg-white text-slate-600 border border-slate-100")}>
                        "{item.obs}"
                      </div>
                    </div>
                  ))}
                  {selectedProblem.items.length === 0 && (
                    <div className="text-center py-12 flex flex-col items-center justify-center gap-3">
                       <CheckCircle2 className="w-12 h-12 text-slate-300 opacity-50" />
                       <p className="text-slate-400 font-medium">Nenhum detalhe disponível para este problema.</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Custom Confirm Modal for Stats */}
        {confirmDialog.isOpen && (
            <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-[110] p-4">
              <div className={cn(
                "rounded-2xl shadow-2xl border w-full max-w-sm overflow-hidden animate-in fade-in zoom-in duration-200 transition-colors",
                isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
              )}>
                <div className="p-6 text-center">
                  <div className={cn(
                    "w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 transition-colors",
                    confirmDialog.isDanger 
                      ? (isDarkMode ? "bg-rose-900/30 text-rose-400" : "bg-rose-50 text-rose-600") 
                      : (isDarkMode ? "bg-blue-900/30 text-blue-400" : "bg-blue-50 text-blue-600")
                  )}>
                    {confirmDialog.isDanger ? <AlertTriangle className="w-8 h-8" /> : <AlertCircle className="w-8 h-8" />}
                  </div>
                  <h3 className={cn("text-xl font-bold mb-2 transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>{confirmDialog.title}</h3>
                  <p className={cn("text-sm mb-6 transition-colors", isDarkMode ? "text-slate-400" : "text-slate-500")}>{confirmDialog.message}</p>
                  
                  <div className="flex gap-3">
                    <button
                      type="button"
                      onClick={() => setConfirmDialog(prev => ({ ...prev, isOpen: false }))}
                      className={cn(
                        "flex-1 px-4 py-3 font-bold rounded-xl transition-colors",
                        isDarkMode ? "text-slate-400 hover:bg-slate-800" : "text-slate-600 hover:bg-slate-100"
                      )}
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={confirmDialog.onConfirm}
                      className={cn(
                        "flex-1 px-4 py-3 text-white font-bold rounded-xl transition-colors",
                        confirmDialog.isDanger ? "bg-rose-600 hover:bg-rose-700" : "bg-blue-600 hover:bg-blue-700"
                      )}
                    >
                      {confirmDialog.confirmText || 'Confirmar'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
  );
}

function BackupConfigModal({ onClose, isDarkMode }: { onClose: () => void, isDarkMode: boolean }) {
  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [backupEmail, setBackupEmail] = useState('contato@distribuidoracoral.com.br');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const docSnap = await getDoc(doc(db, 'settings', 'backup'));
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data.smtpHost) setSmtpHost(data.smtpHost);
          if (data.smtpPort) setSmtpPort(data.smtpPort);
          if (data.smtpUser) setSmtpUser(data.smtpUser);
          if (data.smtpPass) setSmtpPass(data.smtpPass);
          if (data.backupEmail) setBackupEmail(data.backupEmail);
        }
      } catch (error) {
        console.error("Error fetching backup settings:", error);
      } finally {
        setLoading(false);
      }
    };
    fetchSettings();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await setDoc(doc(db, 'settings', 'backup'), {
        smtpHost,
        smtpPort,
        smtpUser,
        smtpPass,
        backupEmail
      });
      alert('Configurações salvas com sucesso!');
      onClose();
    } catch (error) {
      console.error("Error saving backup settings:", error);
      alert('Erro ao salvar configurações.');
    } finally {
      setSaving(false);
    }
  };

  const handleTriggerBackup = async () => {
    try {
      const res = await fetch('/api/trigger-backup', { method: 'POST' });
      if (res.ok) alert('Backup tentou ser disparado com sucesso! Verifique o e-mail de destino.');
      else alert('Erro ao disparar backup (configurações SMTP podem estar incorretas).');
    } catch (e) {
      alert('Erro de conexão com o servidor.');
    }
  };

  const handleDownloadBackup = () => {
    window.location.href = '/api/download-backup';
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
      <div className={cn(
        "rounded-2xl shadow-2xl border w-full max-w-md overflow-hidden animate-in fade-in zoom-in duration-200 transition-colors",
        isDarkMode ? "bg-slate-950 border-slate-800" : "bg-white border-slate-200"
      )}>
        <div className={cn(
          "px-6 py-4 border-b flex items-center justify-between transition-colors",
          isDarkMode ? "border-slate-800 bg-slate-900" : "border-slate-200 bg-slate-50/50"
        )}>
          <h2 className={cn("text-lg font-bold flex items-center gap-2", isDarkMode ? "text-slate-100" : "text-slate-800")}>
            <Mail className={cn("w-5 h-5", isDarkMode ? "text-blue-400" : "text-blue-600")} /> Configurar Backup Automático
          </h2>
          <button onClick={onClose} className={cn(
            "p-2 rounded-full transition-colors",
            isDarkMode ? "text-slate-400 hover:text-slate-200 hover:bg-slate-800" : "text-slate-400 hover:text-slate-600 hover:bg-slate-100"
          )}>
            <X className="w-5 h-5" />
          </button>
        </div>
        
        <div className="p-6">
          {loading ? (
            <div className="flex justify-center py-8"><Loader2 className={cn("w-8 h-8 animate-spin", isDarkMode ? "text-blue-400" : "text-blue-600")} /></div>
          ) : (
            <form onSubmit={handleSave} className="space-y-4">
              <p className={cn("text-sm mb-4", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                O backup automático é enviado diariamente às 23:00. Configure as credenciais do servidor de e-mail (SMTP) que fará o envio.
              </p>
              
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className={cn("block text-xs font-bold mb-1", isDarkMode ? "text-slate-300" : "text-slate-700")}>Servidor SMTP</label>
                  <input type="text" value={smtpHost} onChange={e => setSmtpHost(e.target.value)} className={cn("w-full px-3 py-2 border rounded-lg text-sm outline-none transition-all", isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 focus:bg-slate-700 focus:border-blue-400" : "bg-slate-50 border-slate-200 text-slate-900 focus:bg-white focus:border-blue-500")} required />
                </div>
                <div>
                  <label className={cn("block text-xs font-bold mb-1", isDarkMode ? "text-slate-300" : "text-slate-700")}>Porta</label>
                  <input type="text" value={smtpPort} onChange={e => setSmtpPort(e.target.value)} className={cn("w-full px-3 py-2 border rounded-lg text-sm outline-none transition-all", isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 focus:bg-slate-700 focus:border-blue-400" : "bg-slate-50 border-slate-200 text-slate-900 focus:bg-white focus:border-blue-500")} required />
                </div>
              </div>

              <div>
                <label className={cn("block text-xs font-bold mb-1", isDarkMode ? "text-slate-300" : "text-slate-700")}>E-mail Remetente (Usuário SMTP)</label>
                <input type="email" value={smtpUser} onChange={e => setSmtpUser(e.target.value)} className={cn("w-full px-3 py-2 border rounded-lg text-sm outline-none transition-all", isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 focus:bg-slate-700 focus:border-blue-400" : "bg-slate-50 border-slate-200 text-slate-900 focus:bg-white focus:border-blue-500")} placeholder="seu-email@gmail.com" required />
              </div>

              <div>
                <label className={cn("block text-xs font-bold mb-1", isDarkMode ? "text-slate-300" : "text-slate-700")}>Senha (Senha de Aplicativo)</label>
                <input type="password" value={smtpPass} onChange={e => setSmtpPass(e.target.value)} className={cn("w-full px-3 py-2 border rounded-lg text-sm outline-none transition-all", isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 focus:bg-slate-700 focus:border-blue-400" : "bg-slate-50 border-slate-200 text-slate-900 focus:bg-white focus:border-blue-500")} placeholder="••••••••" required />
              </div>

              <div className={cn("pt-2 border-t", isDarkMode ? "border-slate-800" : "border-slate-100")}>
                <label className={cn("block text-xs font-bold mb-1", isDarkMode ? "text-slate-300" : "text-slate-700")}>E-mail Destinatário (Quem recebe o backup)</label>
                <input type="email" value={backupEmail} onChange={e => setBackupEmail(e.target.value)} className={cn("w-full px-3 py-2 border rounded-lg text-sm outline-none transition-all", isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100 focus:bg-slate-700 focus:border-blue-400" : "bg-slate-50 border-slate-200 text-slate-900 focus:bg-white focus:border-blue-500")} required />
              </div>

              <div className="flex flex-col gap-3 pt-4">
                <button type="button" onClick={handleDownloadBackup} className={cn("flex w-full items-center justify-center gap-2 px-4 py-2 text-sm font-bold rounded-lg transition-colors", isDarkMode ? "text-emerald-400 bg-emerald-900/30 border border-emerald-800 hover:bg-emerald-900/50" : "text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100")}>
                  <Download className="w-4 h-4" />
                  Baixar Copia do Backup Manualmente CSV
                </button>
                <div className="flex items-center gap-3">
                  <button type="button" onClick={handleTriggerBackup} className={cn("px-4 py-2 text-sm font-bold rounded-lg transition-colors flex-1", isDarkMode ? "text-slate-400 bg-slate-800 hover:bg-slate-700" : "text-slate-600 bg-slate-100 hover:bg-slate-200")}>
                    Testar Envio Agora
                  </button>
                  <button type="submit" disabled={saving} className={cn("flex-1 flex items-center justify-center gap-2 px-4 py-2 rounded-lg font-bold transition-colors disabled:opacity-50", isDarkMode ? "bg-blue-500 hover:bg-blue-600 text-white" : "bg-blue-600 hover:bg-blue-700 text-white")}>
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    Salvar Config. Email
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

function DatabaseManagerModal({ onClose, isDarkMode }: { onClose: () => void, isDarkMode: boolean }) {
  const [activeDbTab, setActiveDbTab] = useState<'products' | 'locations' | 'users'>('products');
  const [dbProducts, setDbProducts] = useState<{id: string, description: string, unit: string, location?: string, barcode?: string}[]>([]);
  const [dbLocations, setDbLocations] = useState<{id: string, description: string, code?: string, location?: string}[]>([]);
  const [dbUsers, setDbUsers] = useState<DBUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterUnit, setFilterUnit] = useState('');
  const [newLocationCode, setNewLocationCode] = useState('');
  const [newLocationLoc, setNewLocationLoc] = useState('');
  const [newLocationDesc, setNewLocationDesc] = useState('');
  const [isUploadingLocations, setIsUploadingLocations] = useState(false);
  const [isUploadingProducts, setIsUploadingProducts] = useState(false);
  const [locationSort, setLocationSort] = useState<'code_asc' | 'code_desc' | 'loc_asc' | 'loc_desc'>('code_asc');
  const locationFileInputRef = useRef<HTMLInputElement>(null);
  const productFileInputRef = useRef<HTMLInputElement>(null);

  const [aiLoading, setAiLoading] = useState(false);
  const [showAiModal, setShowAiModal] = useState(false);
  const [aiText, setAiText] = useState('');
  const aiFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const unsubscribeProducts = onSnapshot(collection(db, 'products_db'), (snapshot) => {
      const items: any[] = [];
      snapshot.forEach(doc => items.push({ id: doc.id, ...doc.data() }));
      setDbProducts(items);
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'products_db');
      setLoading(false);
    });

    const unsubscribeLocations = onSnapshot(collection(db, 'locations_db'), (snapshot) => {
      const items: any[] = [];
      snapshot.forEach(doc => items.push({ id: doc.id, ...doc.data() }));
      setDbLocations(items);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'locations_db');
    });

    const unsubscribeUsers = onSnapshot(collection(db, 'users_db'), (snapshot) => {
      const items: any[] = [];
      snapshot.forEach(doc => items.push({ id: doc.id, ...doc.data() }));
      setDbUsers(items);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'users_db');
    });

    return () => {
      unsubscribeProducts();
      unsubscribeLocations();
      unsubscribeUsers();
    };
  }, []);

  const units = useMemo(() => {
    const u = new Set<string>();
    dbProducts.forEach(p => { if (p.unit) u.add(p.unit); });
    return Array.from(u).sort();
  }, [dbProducts]);

  const filtered = useMemo(() => {
    return dbProducts.filter(p => {
      const matchSearch = p.id.toLowerCase().includes(search.toLowerCase()) || 
                          p.description.toLowerCase().includes(search.toLowerCase()) ||
                          (p.barcode && p.barcode.toLowerCase().includes(search.toLowerCase()));
      const matchUnit = filterUnit ? p.unit === filterUnit : true;
      return matchSearch && matchUnit;
    });
  }, [dbProducts, search, filterUnit]);

  const sortedLocations = useMemo(() => {
    return [...dbLocations].sort((a, b) => {
      if (locationSort.startsWith('code')) {
        const valA = a.id || '';
        const valB = b.id || '';
        if (valA < valB) return locationSort === 'code_asc' ? -1 : 1;
        if (valA > valB) return locationSort === 'code_asc' ? 1 : -1;
        return 0;
      } else {
        const valA = a.location || '';
        const valB = b.location || '';
        if (valA < valB) return locationSort === 'loc_asc' ? -1 : 1;
        if (valA > valB) return locationSort === 'loc_asc' ? 1 : -1;
        return 0;
      }
    });
  }, [dbLocations, locationSort]);

  const handleUpdate = async (id: string, field: string, value: any, collectionName: string = 'products_db') => {
    try {
      await setDoc(doc(db, collectionName, id), { [field]: value }, { merge: true });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${collectionName}/${id}`);
    }
  };

  const handleDelete = async (id: string, collectionName: string = 'products_db') => {
    try {
      await deleteDoc(doc(db, collectionName, id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `${collectionName}/${id}`);
    }
  };

  const handleAiProcess = async () => {
    if (!aiText.trim() && !aiFileRef.current?.files?.[0]) return;
    
    setAiLoading(true);
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const parts: any[] = [];
      if (aiText.trim()) parts.push({ text: aiText });
      
      const file = aiFileRef.current?.files?.[0];
      if (file) {
        const reader = new FileReader();
        const base64Promise = new Promise<string>((resolve) => {
          reader.onload = (e) => resolve((e.target?.result as string).split(',')[1]);
        });
        reader.readAsDataURL(file);
        const base64 = await base64Promise;
        parts.push({
          inlineData: { mimeType: file.type, data: base64 }
        });
      }

      if (parts.length === 0) return;

      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: {
          role: "user",
          parts: [
            ...parts,
            { text: "Extract product data from the provided image and/or text. Return a JSON array of objects. Each object must have: 'ref' (string, the product code/reference), 'description' (string, product name), 'unit' (string, e.g., UN, PC, KG), 'barcode' (string, numerical barcode e.g. EAN13). If a barcode is not visible, leave it empty. Ensure all items are extracted." }
          ]
        },
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                ref: { type: Type.STRING },
                description: { type: Type.STRING },
                unit: { type: Type.STRING },
                barcode: { type: Type.STRING }
              },
              required: ["ref", "description"]
            }
          }
        }
      });

      const text = response.text || "[]";
      const items = JSON.parse(text);

      if (items && Array.isArray(items) && items.length > 0) {
        let count = 0;
        let batch = writeBatch(db);
        for (const item of items) {
          if (!item.ref) continue;
          let ref = String(item.ref).trim().replace(/\//g, '-');
          if (ref === '' || ref.toLowerCase() === 'ref') continue;

          let desc = String(item.description || "Sem descrição").trim();
          if (desc.length >= 500) desc = desc.substring(0, 495) + '...';
          
          let unit = String(item.unit || "").trim();
          let barcode = String(item.barcode || "").trim();

          const docRef = doc(db, 'products_db', ref);
          batch.set(docRef, { description: desc, unit, barcode }, { merge: true });
          count++;

          if (count % 490 === 0) {
             await batch.commit();
             batch = writeBatch(db);
          }
        }
        if (count % 490 !== 0) {
           await batch.commit();
        }
        alert(`Sucesso! ${count} produtos foram importados via IA.`);
        setShowAiModal(false);
        setAiText('');
        if (aiFileRef.current) aiFileRef.current.value = '';
      } else {
        alert("A IA não encontrou produtos válidos.");
      }
    } catch (error) {
      console.error(error);
      alert(`Erro no processamento da IA: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setAiLoading(false);
    }
  };

  const handleAddLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLocationCode.trim()) return;
    try {
      const sanitizedId = newLocationCode.trim().toUpperCase().replace(/\//g, '-');
      await setDoc(doc(db, 'locations_db', sanitizedId), {
        code: newLocationCode.trim(),
        location: newLocationLoc.trim().toUpperCase(),
        description: newLocationDesc.trim()
      });
      setNewLocationCode('');
      setNewLocationLoc('');
      setNewLocationDesc('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `locations_db/${newLocationCode}`);
    }
  };

  const handleProductsFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingProducts(true);
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/);
      
      let count = 0;
      let batches = [];
      let currentBatch = writeBatch(db);
      let opCount = 0;
      
      for (const line of lines) {
        if (!line.trim()) continue;
        
        let parts = line.includes('\t') ? line.split('\t') : line.split(/\s{2,}/);
        if (parts.length < 2 && line.includes(';')) parts = line.split(';');

        if (parts.length >= 2) {
          let ref = parts[0].trim().replace(/^["']|["']$/g, '');
          let desc = parts[1].trim().replace(/^["']|["']$/g, '');
          let unit = '';
          let barcode = '';
          
          if (parts.length === 3) {
             const col3 = parts[2].trim().replace(/^["']|["']$/g, '');
             if (/^\d{8,14}$/.test(col3)) {
               barcode = col3;
             } else {
               unit = col3;
             }
          } else if (parts.length >= 4) {
             unit = parts[2].trim().replace(/^["']|["']$/g, '');
             barcode = parts[3].trim().replace(/^["']|["']$/g, '');
          }
          
          desc = desc.replace(new RegExp(`[;,\t]+$`), '').trim();
          
          if (ref.toLowerCase() === 'ref' || ref === '') continue;
          if (!desc) desc = "Sem descrição";
          if (desc.length >= 500) desc = desc.substring(0, 495) + '...';
          ref = ref.replace(/\//g, '-');

          const docRef = doc(db, 'products_db', ref);
          currentBatch.set(docRef, { description: desc, unit: unit, barcode: barcode });
          opCount++;
          count++;
          
          if (opCount === 490) {
            batches.push(currentBatch.commit());
            currentBatch = writeBatch(db);
            opCount = 0;
          }
        }
      }
      
      if (opCount > 0) {
        batches.push(currentBatch.commit());
      }
      
      await Promise.all(batches);
      alert(`Sucesso! ${count} produtos foram importados para o banco de dados.`);
    } catch (error) {
      console.error("Upload failed", error);
      alert(`Erro: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setIsUploadingProducts(false);
      if (productFileInputRef.current) productFileInputRef.current.value = '';
    }
  };

  const handleLocationsFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingLocations(true);
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result as string;
        const lines = text.split('\n');
        
        let itemsToAdd: { id: string, code: string, location: string, description: string }[] = [];

        for (const line of lines) {
          if (!line.trim()) continue;
          
          let cols = line.split(/\t|;/).map(c => c.trim());
          if (cols.length === 1) {
            cols = line.split(/\s{2,}/).map(c => c.trim());
          }

          const hasCT = cols.some(c => c.toUpperCase() === 'CT');
          if (hasCT) {
            let codeStr = '';
            let locStr = '';
            let descStr = '';

            const numCol = cols.find(c => /^\d+$/.test(c));
            if (numCol) codeStr = numCol;

            const locCol = cols.find(c => /^[A-Z]{1,2}\d{1,3}$/i.test(c) && c !== 'CT' && c.length <= 5);
            if (locCol) locStr = locCol.toUpperCase();

            const textCols = cols.filter(c => c !== codeStr && c !== locStr && c.toUpperCase() !== 'CT' && c !== '');
            if (textCols.length > 0) {
               descStr = textCols.reduce((a, b) => a.length > b.length ? a : b, "");
            }

            if (codeStr && (locStr || descStr)) {
               const sanitizedId = codeStr.toUpperCase().replace(/\//g, '-');
               itemsToAdd.push({
                 id: sanitizedId,
                 code: codeStr,
                 location: locStr,
                 description: descStr
               });
            }
          }
        }
        
        const BATCH_SIZE = 50;
        for (let i = 0; i < itemsToAdd.length; i += BATCH_SIZE) {
          const chunk = itemsToAdd.slice(i, i + BATCH_SIZE);
          const batch = writeBatch(db);
          chunk.forEach(item => {
            const ref = doc(db, 'locations_db', item.id);
            batch.set(ref, {
              code: item.code,
              location: item.location,
              description: item.description
            }, { merge: true });

            // Also update products_db with the location
            const prodRef = doc(db, 'products_db', item.id);
            batch.set(prodRef, {
              location: item.location
            }, { merge: true });
          });
          await batch.commit();
        }
      } catch (error) {
         console.error("Error parsing or uploading location file:", error);
      } finally {
         setIsUploadingLocations(false);
         if (locationFileInputRef.current) locationFileInputRef.current.value = '';
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className={cn(
        "rounded-xl shadow-xl w-full max-w-5xl h-[85vh] flex flex-col overflow-hidden border transition-colors",
        isDarkMode ? "bg-slate-950 border-slate-800" : "bg-white border-slate-200"
      )}>
        {/* Header */}
        <div className={cn(
          "flex items-center justify-between px-6 py-4 border-b shrink-0 transition-colors",
          isDarkMode ? "border-slate-800 bg-slate-900" : "border-slate-100 bg-slate-50"
        )}>
          <div className="flex items-center gap-3">
            <div className={cn(
              "p-2 rounded-lg transition-colors",
              isDarkMode ? "bg-blue-900/30 text-blue-400" : "bg-blue-100 text-blue-600"
            )}>
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h3 className={cn("font-bold transition-colors", isDarkMode ? "text-slate-100" : "text-slate-800")}>Gerenciador de Banco de Dados</h3>
              <p className={cn("text-xs transition-colors", isDarkMode ? "text-slate-400" : "text-slate-500")}>Gerencie produtos e localizações do sistema</p>
            </div>
          </div>
          <button onClick={onClose} className={cn(
            "p-2 rounded-lg transition-colors",
            isDarkMode ? "text-slate-400 hover:text-slate-200 hover:bg-slate-800" : "text-slate-400 hover:text-slate-600 hover:bg-slate-200"
          )}>
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className={cn(
          "flex border-b px-4 pt-2 shrink-0 transition-colors",
          isDarkMode ? "border-slate-800 bg-slate-900" : "border-slate-200 bg-slate-50"
        )}>
          <button
            onClick={() => setActiveDbTab('products')}
            className={cn(
              "px-4 py-2 text-sm font-medium border-b-2 transition-colors",
              activeDbTab === 'products' 
                ? (isDarkMode ? "border-blue-400 text-blue-400" : "border-blue-600 text-blue-600") 
                : (isDarkMode ? "border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700" : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300")
            )}
          >
            Banco de Dados de Produtos
          </button>
          <button
            onClick={() => setActiveDbTab('locations')}
            className={cn(
              "px-4 py-2 text-sm font-medium border-b-2 transition-colors",
              activeDbTab === 'locations' 
                ? (isDarkMode ? "border-blue-400 text-blue-400" : "border-blue-600 text-blue-600") 
                : (isDarkMode ? "border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700" : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300")
            )}
          >
            Localizações
          </button>
          <button
            onClick={() => setActiveDbTab('users')}
            className={cn(
              "px-4 py-2 text-sm font-medium border-b-2 transition-colors",
              activeDbTab === 'users' 
                ? (isDarkMode ? "border-blue-400 text-blue-400" : "border-blue-600 text-blue-600") 
                : (isDarkMode ? "border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700" : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300")
            )}
          >
            Usuários / Operadores
          </button>
        </div>
        
        {activeDbTab === 'products' ? (
          <>
            {/* Toolbar */}
            <div className={cn(
              "p-4 border-b flex flex-wrap items-center gap-4 shrink-0 transition-colors",
              isDarkMode ? "border-slate-800 bg-slate-900" : "border-slate-100 bg-white"
            )}>
              <div className="relative flex-1 min-w-[200px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  placeholder="Buscar REF ou descrição..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className={cn(
                    "w-full pl-9 pr-4 py-2 border focus:ring-1 focus:ring-blue-500 rounded-lg text-sm transition-all outline-none",
                    isDarkMode ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-400 text-slate-100" : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 text-slate-900"
                  )}
                />
              </div>
              
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-400" />
                <select
                  value={filterUnit}
                  onChange={(e) => setFilterUnit(e.target.value)}
                  className={cn(
                    "py-2 pl-3 pr-8 border focus:ring-1 focus:ring-blue-500 rounded-lg text-sm transition-all outline-none appearance-none cursor-pointer",
                    isDarkMode ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-400 text-slate-100" : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 text-slate-900"
                  )}
                >
                  <option value="">Todas as Unidades</option>
                  {units.map(u => (
                    <option key={u} value={u}>{u}</option>
                  ))}
                </select>
              </div>

              <div className={cn(
                "px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 border transition-colors",
                isDarkMode ? "bg-blue-900/30 text-blue-400 border-blue-800" : "bg-blue-50 text-blue-700 border-blue-100"
              )}>
                <span>Total:</span>
                <span className={cn(
                  "px-2 py-0.5 rounded shadow-sm transition-colors",
                  isDarkMode ? "bg-slate-800 text-blue-300" : "bg-white text-blue-800"
                )}>{filtered.length}</span>
              </div>
              <div className="flex items-center gap-2 ml-auto">
                <input 
                  type="file" 
                  accept=".txt,.csv" 
                  className="hidden" 
                  ref={productFileInputRef}
                  onChange={handleProductsFileUpload}
                />
                <button 
                  onClick={() => productFileInputRef.current?.click()}
                  disabled={isUploadingProducts}
                  className={cn(
                    "px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2",
                    isDarkMode ? "bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700" : "bg-white hover:bg-slate-50 text-slate-700 border-slate-200 border"
                  )}
                >
                  {isUploadingProducts ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  Importar CSV
                </button>
                <button 
                  onClick={() => setShowAiModal(!showAiModal)}
                  className={cn(
                    "px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2",
                    isDarkMode ? "bg-purple-600 hover:bg-purple-700 text-white" : "bg-purple-600 hover:bg-purple-700 text-white"
                  )}
                >
                  <Zap className="w-4 h-4" />
                  Importar via IA
                </button>
              </div>
            </div>

            {showAiModal && (
              <div className={cn("p-4 border-b border-purple-200 bg-purple-50 shrink-0", isDarkMode && "bg-purple-900/20 border-purple-800")}>
                <h4 className={cn("text-sm font-bold mb-2", isDarkMode ? "text-purple-300" : "text-purple-800")}>Importador Inteligente (IA)</h4>
                <p className={cn("text-xs mb-3", isDarkMode ? "text-purple-400" : "text-purple-700")}>Cole texto ou adicione uma imagem com dados (ex: etiqueta, nota fiscal, lista). A IA extrairá os dados de código, descrição, unidade e EAN automaticamente.</p>
                
                <div className="flex flex-col gap-3">
                  <textarea
                    value={aiText}
                    onChange={(e) => setAiText(e.target.value)}
                    placeholder="Cole dados soltos ou textos aqui..."
                    className={cn(
                      "w-full p-2 border rounded-md text-sm outline-none resize-none h-20",
                      isDarkMode ? "bg-slate-800 border-slate-700 text-slate-100" : "bg-white border-purple-200 text-slate-800"
                    )}
                  />
                  
                  <div className="flex items-center gap-3">
                    <input
                      type="file"
                      accept="image/*,.pdf"
                      ref={aiFileRef}
                      className="text-sm text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-purple-50 file:text-purple-700 hover:file:bg-purple-100 transition-all dark:file:bg-purple-900/50 dark:file:text-purple-300"
                    />
                    
                    <button
                      onClick={handleAiProcess}
                      disabled={aiLoading}
                      className={cn(
                        "ml-auto px-6 py-2 rounded-lg font-bold text-sm transition-all disabled:opacity-50 flex items-center gap-2 shadow-[0_4px_0_rgb(126,34,206)] hover:translate-y-1 hover:shadow-[0_0px_0_rgb(126,34,206)]",
                        isDarkMode ? "bg-purple-500 text-white" : "bg-purple-600 text-white"
                      )}
                    >
                      {aiLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
                      Processar Dados
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Table */}
            <div className={cn("flex-1 overflow-auto p-4 transition-colors", isDarkMode ? "bg-slate-950" : "bg-slate-50")}>
              {loading ? (
                <div className="h-full flex items-center justify-center">
                  <Loader2 className={cn("w-8 h-8 animate-spin", isDarkMode ? "text-blue-400" : "text-blue-600")} />
                </div>
              ) : (
                <div className={cn(
                  "rounded-xl shadow-sm border overflow-hidden transition-colors",
                  isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
                )}>
                  <table className="w-full text-left text-sm">
                    <thead className={cn(
                      "border-b font-semibold sticky top-0 z-10 transition-colors",
                      isDarkMode ? "bg-slate-800 border-slate-700 text-slate-300" : "bg-slate-50 border-slate-200 text-slate-600"
                    )}>
                      <tr>
                        <th className="px-4 py-3 w-32 border-none">REF</th>
                        <th className="px-4 py-3 border-none">Descrição</th>
                        <th className="px-4 py-3 w-32 border-none">Cód. Barras</th>
                        <th className="px-4 py-3 w-24 border-none">Unidade</th>
                        <th className="px-4 py-3 w-40 border-none">Localização</th>
                        <th className="px-4 py-3 w-16 text-center border-none">Ações</th>
                      </tr>
                    </thead>
                    <tbody className={cn("divide-y transition-colors", isDarkMode ? "divide-slate-800" : "divide-slate-100")}>
                      {filtered.length > 0 ? (
                        filtered.map((product) => (
                          <DbProductRow 
                            key={product.id} 
                            product={product} 
                            locations={dbLocations}
                            onUpdate={(id, field, value) => handleUpdate(id, field, value, 'products_db')}
                            onDelete={(id) => handleDelete(id, 'products_db')}
                            isDarkMode={isDarkMode}
                          />
                        ))
                      ) : (
                        <tr>
                          <td colSpan={6} className={cn("px-4 py-8 text-center", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                            Nenhum produto encontrado com os filtros atuais.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : activeDbTab === 'locations' ? (
          <div className={cn("flex-1 flex flex-col p-4 overflow-hidden transition-colors", isDarkMode ? "bg-slate-950" : "bg-slate-50")}>
            <div className="flex items-center justify-between mb-2">
               <h4 className={cn("text-sm font-bold transition-colors", isDarkMode ? "text-slate-100" : "text-slate-700")}>Localizações</h4>
               <div className={cn(
                  "px-3 py-1 rounded-lg text-sm flex items-center gap-2 border transition-colors",
                  isDarkMode ? "bg-blue-900/30 text-blue-400 border-blue-800" : "bg-blue-50 text-blue-700 border-blue-100"
                )}>
                  <span>Total de itens:</span>
                  <span className="font-bold">{dbLocations.length}</span>
               </div>
            </div>
            <div className={cn(
              "p-4 rounded-xl shadow-sm border mb-4 shrink-0 transition-colors",
              isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            )}>
              <form onSubmit={handleAddLocation} className="flex flex-col sm:flex-row gap-3">
                <input
                  type="text"
                  placeholder="Código (ex: 827)"
                  value={newLocationCode}
                  onChange={(e) => setNewLocationCode(e.target.value)}
                  className={cn(
                    "w-full sm:w-32 px-3 py-2 border focus:ring-1 focus:ring-blue-500 rounded-lg text-sm transition-all outline-none uppercase",
                    isDarkMode ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-400 text-slate-100" : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 text-slate-900"
                  )}
                  required
                />
                <input
                  type="text"
                  placeholder="Localização (ex: D05)"
                  value={newLocationLoc}
                  onChange={(e) => setNewLocationLoc(e.target.value)}
                  className={cn(
                    "w-full sm:w-48 px-3 py-2 border focus:ring-1 focus:ring-blue-500 rounded-lg text-sm transition-all outline-none uppercase",
                    isDarkMode ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-400 text-slate-100" : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 text-slate-900"
                  )}
                  required
                />
                <input
                  type="text"
                  placeholder="Descrição do Produto"
                  value={newLocationDesc}
                  onChange={(e) => setNewLocationDesc(e.target.value)}
                  className={cn(
                    "flex-1 px-3 py-2 border focus:ring-1 focus:ring-blue-500 rounded-lg text-sm transition-all outline-none",
                    isDarkMode ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-400 text-slate-100" : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 text-slate-900"
                  )}
                  required
                />
                <button type="submit" className={cn(
                  "px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2",
                  isDarkMode ? "bg-blue-500 hover:bg-blue-600 text-white" : "bg-blue-600 hover:bg-blue-700 text-white"
                )}>
                  <Plus className="w-4 h-4" /> Adicionar
                </button>
                <div className="relative flex items-center justify-center sm:ml-2">
                   <input
                     type="file"
                     accept=".txt,.csv,.tsv"
                     ref={locationFileInputRef}
                     onChange={handleLocationsFileUpload}
                     className="hidden"
                   />
                   <button 
                     type="button" 
                     onClick={() => locationFileInputRef.current?.click()}
                     disabled={isUploadingLocations}
                     className={cn(
                      "px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2 border",
                      isDarkMode ? "bg-slate-800 border-slate-700 hover:bg-slate-700 text-slate-100 disabled:opacity-50" : "bg-white border-slate-300 hover:bg-slate-50 text-slate-700 disabled:opacity-50"
                     )}
                     title="Subir Base de Dados (.txt)"
                   >
                     {isUploadingLocations ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                     Subir DB (.txt)
                   </button>
                </div>
              </form>
            </div>

            <div className={cn(
              "flex-1 overflow-auto border rounded-xl shadow-sm transition-colors",
              isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            )}>
              <table className="w-full text-left text-sm">
                <thead className={cn(
                  "border-b font-semibold sticky top-0 z-10 transition-colors",
                  isDarkMode ? "bg-slate-800 border-slate-700 text-slate-300" : "bg-slate-50 border-slate-200 text-slate-600"
                )}>
                  <tr>
                    <th 
                      className="px-4 py-3 w-32 cursor-pointer hover:bg-slate-500/10 transition-colors"
                      onClick={() => setLocationSort(locationSort === 'code_asc' ? 'code_desc' : 'code_asc')}
                    >
                      <div className="flex items-center gap-2">
                        Código
                        {locationSort === 'code_asc' && <ArrowDownAZ className="w-4 h-4" />}
                        {locationSort === 'code_desc' && <ArrowUpZA className="w-4 h-4" />}
                        {!locationSort.startsWith('code') && <ArrowUpDown className="w-4 h-4 opacity-30" />}
                      </div>
                    </th>
                    <th 
                      className="px-4 py-3 w-48 cursor-pointer hover:bg-slate-500/10 transition-colors"
                      onClick={() => setLocationSort(locationSort === 'loc_asc' ? 'loc_desc' : 'loc_asc')}
                    >
                      <div className="flex items-center gap-2">
                        Localização
                        {locationSort === 'loc_asc' && <ArrowDownAZ className="w-4 h-4" />}
                        {locationSort === 'loc_desc' && <ArrowUpZA className="w-4 h-4" />}
                        {!locationSort.startsWith('loc') && <ArrowUpDown className="w-4 h-4 opacity-30" />}
                      </div>
                    </th>
                    <th className="px-4 py-3 border-none">Descrição</th>
                    <th className="px-4 py-3 w-16 text-center border-none">Ações</th>
                  </tr>
                </thead>
                <tbody className={cn("divide-y transition-colors", isDarkMode ? "divide-slate-800" : "divide-slate-100")}>
                  {sortedLocations.length > 0 ? (
                    sortedLocations.map((loc) => (
                      <tr key={loc.id} className={cn("transition-colors group", isDarkMode ? "hover:bg-slate-800/50" : "hover:bg-slate-50")}>
                        <td className={cn("px-4 py-2 font-mono font-medium transition-colors", isDarkMode ? "text-slate-400" : "text-slate-600")}>
                          {loc.id}
                        </td>
                        <td className="px-4 py-2">
                          <input
                            type="text"
                            defaultValue={loc.location}
                            onBlur={(e) => {
                              if (e.target.value !== loc.location) {
                                handleUpdate(loc.id, 'location', e.target.value.toUpperCase(), 'locations_db');
                              }
                            }}
                            className={cn(
                              "w-full bg-transparent border border-transparent rounded px-2 py-1 outline-none transition-all uppercase",
                              isDarkMode ? "hover:border-slate-700 focus:bg-slate-800 focus:border-blue-500 text-slate-100" : "hover:border-slate-200 focus:bg-white focus:border-blue-400 text-slate-900"
                            )}
                          />
                        </td>
                        <td className="px-4 py-2">
                          <input
                            type="text"
                            defaultValue={loc.description}
                            onBlur={(e) => {
                              if (e.target.value !== loc.description) {
                                handleUpdate(loc.id, 'description', e.target.value, 'locations_db');
                              }
                            }}
                            className={cn(
                              "w-full bg-transparent border border-transparent rounded px-2 py-1 outline-none transition-all",
                              isDarkMode ? "hover:border-slate-700 focus:bg-slate-800 focus:border-blue-500 text-slate-100" : "hover:border-slate-200 focus:bg-white focus:border-blue-400 text-slate-900"
                            )}
                          />
                        </td>
                        <td className="px-4 py-2 text-center">
                          <button
                            onClick={() => handleDelete(loc.id, 'locations_db')}
                            className={cn(
                              "p-1.5 rounded transition-colors opacity-0 group-hover:opacity-100",
                              isDarkMode ? "text-slate-500 hover:text-rose-400 hover:bg-rose-900/30" : "text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            )}
                            title="Excluir Localização"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={3} className={cn("px-4 py-8 text-center", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                        Nenhuma localização cadastrada.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className={cn("flex-1 flex flex-col p-4 overflow-hidden transition-colors", isDarkMode ? "bg-slate-950" : "bg-slate-50")}>
            <div className={cn(
              "p-4 rounded-xl shadow-sm border mb-4 shrink-0 transition-colors",
              isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            )}>
              <h4 className={cn("text-sm font-bold mb-3 transition-colors", isDarkMode ? "text-slate-100" : "text-slate-700")}>Novo Usuário / Operador</h4>
              <form 
                onSubmit={async (e) => {
                  e.preventDefault();
                  const form = e.target as HTMLFormElement;
                  const nameEl = form.elements.namedItem('userName') as HTMLInputElement;
                  const terminalEl = form.elements.namedItem('userTerminal') as HTMLInputElement;
                  const passEl = form.elements.namedItem('userPass') as HTMLInputElement;
                  if (nameEl.value.trim()) {
                    await addDoc(collection(db, 'users_db'), {
                      name: nameEl.value.trim(),
                      terminalId: terminalEl.value.trim() || null,
                      password: passEl.value.trim() || null,
                      role: 'operador',
                      createdAt: Date.now()
                    });
                    form.reset();
                  }
                }} 
                className="flex gap-3"
              >
                <input
                  name="userName"
                  type="text"
                  placeholder="Nome do Operador"
                  className={cn(
                    "flex-1 px-3 py-2 border focus:ring-1 focus:ring-blue-500 rounded-lg text-sm transition-all outline-none",
                    isDarkMode ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-400 text-slate-100" : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 text-slate-900"
                  )}
                  required
                />
                <input
                  name="userPass"
                  type="password"
                  placeholder="Senha (opcional)"
                  className={cn(
                    "w-32 px-3 py-2 border focus:ring-1 focus:ring-blue-500 rounded-lg text-sm transition-all outline-none",
                    isDarkMode ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-400 text-slate-100" : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 text-slate-900"
                  )}
                />
                <input
                  name="userTerminal"
                  type="text"
                  placeholder="Terminal"
                  className={cn(
                    "w-64 px-3 py-2 border focus:ring-1 focus:ring-blue-500 rounded-lg text-sm transition-all outline-none",
                    isDarkMode ? "bg-slate-800 border-slate-700 focus:bg-slate-700 focus:border-blue-400 text-slate-100" : "bg-slate-50 border-slate-200 focus:bg-white focus:border-blue-500 text-slate-900"
                  )}
                />
                <button type="submit" className={cn(
                  "px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2",
                  isDarkMode ? "bg-blue-500 hover:bg-blue-600 text-white" : "bg-blue-600 hover:bg-blue-700 text-white"
                )}>
                  <UserPlus className="w-4 h-4" /> Cadastrar
                </button>
              </form>
            </div>

            <div className={cn(
              "flex-1 overflow-auto border rounded-xl shadow-sm transition-colors",
              isDarkMode ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            )}>
              <table className="w-full text-left text-sm">
                <thead className={cn(
                  "border-b font-semibold sticky top-0 z-10 transition-colors",
                  isDarkMode ? "bg-slate-800 border-slate-700 text-slate-300" : "bg-slate-50 border-slate-200 text-slate-600"
                )}>
                  <tr>
                    <th className="px-4 py-3 border-none">Nome do Operador</th>
                    <th className="px-4 py-3 border-none">Terminal Designado</th>
                    <th className="px-4 py-3 w-40 border-none">Senha</th>
                    <th className="px-4 py-3 w-16 text-center border-none">Ações</th>
                  </tr>
                </thead>
                <tbody className={cn("divide-y transition-colors", isDarkMode ? "divide-slate-800" : "divide-slate-100")}>
                  {dbUsers.length > 0 ? (
                    dbUsers.map((user) => (
                      <tr key={user.id} className={cn("transition-colors group", isDarkMode ? "hover:bg-slate-800/50" : "hover:bg-slate-50")}>
                        <td className="px-4 py-2">
                          <input
                            type="text"
                            defaultValue={user.name}
                            onBlur={(e) => {
                              if (e.target.value !== user.name) {
                                handleUpdate(user.id, 'name', e.target.value, 'users_db');
                              }
                            }}
                            className={cn(
                              "w-full bg-transparent border border-transparent rounded px-2 py-1 outline-none transition-all",
                              isDarkMode ? "hover:border-slate-700 focus:bg-slate-800 focus:border-blue-500 text-slate-100" : "hover:border-slate-200 focus:bg-white focus:border-blue-400 text-slate-900"
                            )}
                          />
                        </td>
                        <td className="px-4 py-2">
                          <input
                            type="text"
                            defaultValue={user.terminalId || ''}
                            placeholder="Nenhum"
                            onBlur={(e) => {
                              if (e.target.value !== user.terminalId) {
                                handleUpdate(user.id, 'terminalId', e.target.value, 'users_db');
                              }
                            }}
                            className={cn(
                              "w-full bg-transparent border border-transparent rounded px-2 py-1 outline-none transition-all font-mono text-xs",
                              isDarkMode ? "hover:border-slate-700 focus:bg-slate-800 focus:border-blue-500 text-slate-400" : "hover:border-slate-200 focus:bg-white focus:border-blue-400 text-slate-600"
                            )}
                          />
                        </td>
                        <td className="px-4 py-2">
                          <input
                            type="password"
                            placeholder={user.password ? "••••••" : "Sem senha"}
                            onBlur={(e) => {
                              if (e.target.value) {
                                handleUpdate(user.id, 'password', e.target.value, 'users_db');
                                e.target.value = '';
                              }
                            }}
                            className={cn(
                              "w-full bg-transparent border border-transparent rounded px-2 py-1 outline-none transition-all",
                              isDarkMode ? "hover:border-slate-700 focus:bg-slate-800 focus:border-blue-500 text-slate-100" : "hover:border-slate-200 focus:bg-white focus:border-blue-400 text-slate-900"
                            )}
                          />
                        </td>
                        <td className="px-4 py-2 text-center">
                          <button
                            onClick={() => handleDelete(user.id, 'users_db')}
                            className={cn(
                              "p-1.5 rounded transition-colors opacity-0 group-hover:opacity-100",
                              isDarkMode ? "text-slate-500 hover:text-rose-400 hover:bg-rose-900/30" : "text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            )}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={3} className={cn("px-4 py-8 text-center", isDarkMode ? "text-slate-400" : "text-slate-500")}>
                        Nenhum usuário cadastrado.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface DbProductRowProps {
  product: { id: string; description: string; unit: string; location?: string, barcode?: string };
  locations: { id: string; description: string, code?: string, location?: string }[];
  onUpdate: (id: string, field: string, value: any) => void;
  onDelete: (id: string) => void;
  isDarkMode: boolean;
}

const DbProductRow: React.FC<DbProductRowProps> = ({ 
  product, 
  locations,
  onUpdate,
  onDelete,
  isDarkMode
}) => {
  const [desc, setDesc] = useState(product.description || '');
  const [unit, setUnit] = useState(product.unit || '');
  const [barcode, setBarcode] = useState(product.barcode || '');

  // Sync state if external changes occur
  useEffect(() => { setDesc(product.description || ''); }, [product.description]);
  useEffect(() => { setUnit(product.unit || ''); }, [product.unit]);
  useEffect(() => { setBarcode(product.barcode || ''); }, [product.barcode]);

  return (
    <tr className={cn(
      "transition-colors group",
      isDarkMode ? "hover:bg-slate-800/50" : "hover:bg-slate-50"
    )}>
      <td className={cn("px-4 py-2 font-mono font-medium transition-colors", isDarkMode ? "text-slate-400" : "text-slate-600")}>
        {product.id}
      </td>
      <td className="px-4 py-2">
        <input
          type="text"
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          onBlur={() => { if (desc !== product.description) onUpdate(product.id, 'description', desc); }}
          className={cn(
            "w-full bg-transparent border border-transparent rounded px-2 py-1 outline-none transition-all",
            isDarkMode ? "hover:border-slate-700 focus:bg-slate-800 focus:border-blue-500 text-slate-100" : "hover:border-slate-200 focus:bg-white focus:border-blue-400 text-slate-900"
          )}
        />
      </td>
      <td className="px-4 py-2">
        <input
          type="text"
          value={barcode}
          onChange={(e) => setBarcode(e.target.value)}
          onBlur={() => { if (barcode !== (product.barcode || '')) onUpdate(product.id, 'barcode', barcode); }}
          className={cn(
            "w-full bg-transparent border border-transparent rounded px-2 py-1 text-sm outline-none transition-all font-mono",
            isDarkMode ? "hover:border-slate-700 focus:bg-slate-800 focus:border-blue-500 text-slate-100" : "hover:border-slate-200 focus:bg-white focus:border-blue-400 text-slate-900"
          )}
          placeholder="EAN-13"
        />
      </td>
      <td className="px-4 py-2">
        <input
          type="text"
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
          onBlur={() => { if (unit !== product.unit) onUpdate(product.id, 'unit', unit); }}
          className={cn(
            "w-full max-w-[80px] uppercase bg-transparent border border-transparent rounded px-2 py-1 outline-none transition-all font-bold",
            isDarkMode ? "hover:border-slate-700 focus:bg-slate-800 focus:border-blue-500 text-slate-400" : "hover:border-slate-200 focus:bg-white focus:border-blue-400 text-slate-900"
          )}
        />
      </td>
      <td className="px-4 py-2">
        {(() => {
          const matchedLocation = locations.find(l => l.id === product.id)?.location;
          return (
            <div className={cn(
              "px-2 py-1 rounded inline-block font-mono text-sm",
              matchedLocation 
                ? (isDarkMode ? "bg-slate-800 text-slate-300 border border-slate-700" : "bg-slate-100 text-slate-700 border border-slate-200")
                : (isDarkMode ? "text-slate-500 italic" : "text-slate-400 italic")
            )}>
              {matchedLocation || 'Sem Local'}
            </div>
          );
        })()}
      </td>
      <td className="px-4 py-2 text-center">
        <button
          onClick={() => {
            if (window.confirm('Excluir este produto do banco de dados permanentemente?')) {
              onDelete(product.id);
            }
          }}
          className={cn(
            "p-1.5 rounded transition-colors opacity-0 group-hover:opacity-100",
            isDarkMode ? "text-slate-500 hover:text-rose-400 hover:bg-rose-900/30" : "text-slate-400 hover:text-rose-600 hover:bg-rose-50"
          )}
          title="Excluir do Banco de Dados"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </td>
    </tr>
  );
}

