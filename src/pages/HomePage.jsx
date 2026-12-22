import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Container,
  Divider,
  Drawer,
  FormControl,
  InputAdornment,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import CustomCalendarHeader from '../components/CustomCalendarHeader';
import ToBuyList from './ToBuyList';

dayjs.extend(customParseFormat);
dayjs.locale('zh-cn');

// Keep the existing spreadsheet. GoodsID column D is the new imageUrl column.
const SPREADSHEET_ID = '1onhaEhn7RftQFLYeZeL9uHfD0Ci8pN1d_GJRk4h5OyU';
const DATE_FORMAT = 'DD-MM-YYYY';
const PENDING_STORAGE_KEY = 'jaslinghome.pendingChanges.v1';
const REQUEST_STORAGE_KEY = 'jaslinghome.pendingRequest.v1';
const PAGE_SIZE = 24;

const emptyPending = () => ({ deductions: {}, additions: [] });

function parseSheetDate(value) {
  if (!value) return null;
  const parsed = dayjs(value, DATE_FORMAT, true);
  return parsed.isValid() ? parsed : null;
}

function formatSheetDate(value) {
  return value && dayjs(value).isValid() ? dayjs(value).format(DATE_FORMAT) : '';
}

function createClientId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function loadPendingChanges() {
  try {
    const saved = JSON.parse(localStorage.getItem(PENDING_STORAGE_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return emptyPending();
    return {
      deductions:
        saved.deductions && typeof saved.deductions === 'object'
          ? saved.deductions
          : {},
      additions: Array.isArray(saved.additions) ? saved.additions : [],
    };
  } catch {
    return emptyPending();
  }
}

async function readJsonResponse(response) {
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { message: text };
  }
  if (!response.ok || data.success === false) {
    throw new Error(data.message || `請求失敗（${response.status}）`);
  }
  return data;
}

async function compressImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('請選擇圖片檔案');

  const bitmap = await createImageBitmap(file);

  // Resize only: keep the whole image and its original aspect ratio.
  // The longest side is capped at 800px; smaller images are not enlarged.
  const scale = Math.min(1, 800 / bitmap.width, 800 / bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('圖片壓縮失敗'));
          return;
        }
        resolve(new File([blob], 'item-image.webp', { type: 'image/webp' }));
      },
      'image/webp',
      0.82,
    );
  });
}

function HomePage() {
  const [inventoryData, setInventoryData] = useState([]);
  const [goodsData, setGoodsData] = useState([]);
  const [locationOptions, setLocationOptions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  const [showToBuyList, setShowToBuyList] = useState(false);
  const [openLogDrawer, setOpenLogDrawer] = useState(false);
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [visibleLogCount, setVisibleLogCount] = useState(10);

  const [searchText, setSearchText] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('全部');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortBy, setSortBy] = useState('category');
  const [visibleItemCount, setVisibleItemCount] = useState(PAGE_SIZE);

  const [pendingChanges, setPendingChanges] = useState(loadPendingChanges);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [applyError, setApplyError] = useState('');
  const [commonPurchaseLocation, setCommonPurchaseLocation] = useState('');
  const [commonPurchaseDate, setCommonPurchaseDate] = useState(dayjs());

  const [batchGoodsId, setBatchGoodsId] = useState(null);
  const [manageOpen, setManageOpen] = useState(false);
  const [manageFilter, setManageFilter] = useState('missing');
  const [editingGoodsId, setEditingGoodsId] = useState(null);
  const [imageUrlDraft, setImageUrlDraft] = useState('');
  const [manageBusy, setManageBusy] = useState(false);
  const [manageError, setManageError] = useState('');
  const [newGoodsType, setNewGoodsType] = useState('');
  const [newGoodsName, setNewGoodsName] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const fileInputRef = useRef(null);
  const uploadGoodsIdRef = useRef(null);

  useEffect(() => {
    localStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(pendingChanges));
  }, [pendingChanges]);

  useEffect(() => {
    setVisibleItemCount(PAGE_SIZE);
  }, [searchText, selectedCategory, statusFilter, sortBy]);

  const loadSheetDataForReading = useCallback(() => {
    setLoading(true);
    setError(null);

    if (!window.gapi?.client?.sheets) {
      setError('Google API 用戶端程式庫尚未完全載入。');
      setLoading(false);
      return;
    }

    window.gapi.client.sheets.spreadsheets.values
      .batchGet({
        spreadsheetId: SPREADSHEET_ID,
        ranges: ['HouseInventory!A2:I', 'GoodsID!A2:D', 'Location!A2:A'],
      })
      .then((response) => {
        const inventoryRows = response.result.valueRanges[0].values || [];
        const goodsRows = response.result.valueRanges[1].values || [];
        const locationRows = response.result.valueRanges[2].values || [];

        setInventoryData(
          inventoryRows
            .filter((row) => row[0])
            .map((row) => ({
              id: String(row[0]).trim(),
              goodsId: String(row[1] || '').trim(),
              itemType: row[2] || '',
              itemName: row[3] || '',
              quantity: Number.parseInt(row[4], 10) || 0,
              unitPrice: Number(row[5]) || 0,
              purchaseLocation: row[6] || '',
              purchaseDate: row[7] || '',
              expirationDate: row[8] || '',
            })),
        );

        setGoodsData(
          goodsRows
            .filter((row) => row[0])
            .map((row) => ({
              id: String(row[0]).trim(),
              type: row[1] || '未分類',
              name: row[2] || '',
              imageUrl: row[3] || '',
            })),
        );

        setLocationOptions(
          [...new Set(locationRows.map((row) => String(row[0] || '').trim()).filter(Boolean))],
        );
        setLoading(false);
      })
      .catch((reason) => {
        console.error('Error fetching data:', reason?.result || reason);
        setError(
          `無法載入資料：${reason?.result?.error?.message || '請檢查 Google Sheet 設定或 API 金鑰。'}`,
        );
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    const initClient = () => {
      const apiKey = import.meta.env.VITE_GAPI_READ_API_KEY;
      if (!apiKey) {
        setError('前端讀取用的 API 金鑰未設定，無法顯示資料。');
        setLoading(false);
        return;
      }

      window.gapi.client
        .init({
          apiKey,
          discoveryDocs: ['https://sheets.googleapis.com/$discovery/rest?version=v4'],
        })
        .then(loadSheetDataForReading)
        .catch((err) => {
          console.error('Error initializing GAPI client', err);
          setError('無法初始化 Google API 用戶端。');
          setLoading(false);
        });
    };

    if (window.gapi) {
      window.gapi.load('client', initClient);
    } else {
      setError('Google API 用戶端程式庫載入失敗。請檢查網路連線和指令碼標籤。');
      setLoading(false);
    }
  }, [loadSheetDataForReading]);

  // Remove stale local changes after the real inventory has loaded.
  useEffect(() => {
    if (loading || goodsData.length === 0) return;
    const batchById = new Map(inventoryData.map((batch) => [batch.id, batch]));
    const goodsIds = new Set(goodsData.map((goods) => goods.id));

    setPendingChanges((current) => {
      const deductions = Object.fromEntries(
        Object.entries(current.deductions)
          .map(([batchId, quantity]) => [
            batchId,
            Math.min(Number(quantity) || 0, batchById.get(batchId)?.quantity || 0),
          ])
          .filter(([, quantity]) => quantity > 0),
      );
      const additions = current.additions.filter((addition) => goodsIds.has(addition.goodsId));

      if (
        JSON.stringify(deductions) === JSON.stringify(current.deductions) &&
        additions.length === current.additions.length
      ) {
        return current;
      }
      return { deductions, additions };
    });
  }, [loading, inventoryData, goodsData]);

  const categories = useMemo(
    () => [...new Set(goodsData.map((goods) => goods.type).filter(Boolean))],
    [goodsData],
  );

  const items = useMemo(() => {
    const batchesByGoodsId = new Map();
    inventoryData.forEach((batch) => {
      const batches = batchesByGoodsId.get(batch.goodsId) || [];
      batches.push(batch);
      batchesByGoodsId.set(batch.goodsId, batches);
    });

    const knownGoodsIds = new Set(goodsData.map((goods) => goods.id));
    const orphanGoods = inventoryData
      .filter((batch) => batch.goodsId && !knownGoodsIds.has(batch.goodsId))
      .map((batch) => ({
        id: batch.goodsId,
        type: batch.itemType || '未分類',
        name: batch.itemName || batch.goodsId,
        imageUrl: '',
      }));

    const allGoods = [
      ...goodsData,
      ...[...new Map(orphanGoods.map((goods) => [goods.id, goods])).values()],
    ];

    return allGoods.map((goods) => {
      const batches = [...(batchesByGoodsId.get(goods.id) || [])].sort((a, b) => {
        const aExpiry = parseSheetDate(a.expirationDate);
        const bExpiry = parseSheetDate(b.expirationDate);
        if (!aExpiry && !bExpiry) return a.id.localeCompare(b.id);
        if (!aExpiry) return 1;
        if (!bExpiry) return -1;
        return aExpiry.valueOf() - bExpiry.valueOf();
      });

      const stock = batches.reduce((sum, batch) => sum + batch.quantity, 0);
      const pendingDeduction = batches.reduce(
        (sum, batch) => sum + (Number(pendingChanges.deductions[batch.id]) || 0),
        0,
      );
      const pendingAddition = pendingChanges.additions
        .filter((addition) => addition.goodsId === goods.id)
        .reduce((sum, addition) => sum + (Number(addition.quantity) || 0), 0);

      const earliestBatch = batches.find(
        (batch) =>
          batch.quantity - (Number(pendingChanges.deductions[batch.id]) || 0) > 0 &&
          parseSheetDate(batch.expirationDate),
      );
      const latestBatch = [...batches]
        .filter((batch) => parseSheetDate(batch.purchaseDate))
        .sort(
          (a, b) =>
            parseSheetDate(b.purchaseDate).valueOf() -
            parseSheetDate(a.purchaseDate).valueOf(),
        )[0];

      return {
        ...goods,
        batches,
        stock,
        pendingDeduction,
        pendingAddition,
        projectedStock: stock - pendingDeduction + pendingAddition,
        earliestExpiry: earliestBatch?.expirationDate || '',
        latestBatch,
      };
    });
  }, [goodsData, inventoryData, pendingChanges]);

  const visibleItems = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    const today = dayjs().startOf('day');

    const filtered = items.filter((item) => {
      if (selectedCategory !== '全部' && item.type !== selectedCategory) return false;
      if (query && !`${item.type} ${item.name}`.toLowerCase().includes(query)) return false;
      if (statusFilter === 'inStock' && item.projectedStock <= 0) return false;
      if (statusFilter === 'lowStock' && !(item.projectedStock > 0 && item.projectedStock <= 2)) {
        return false;
      }
      if (statusFilter === 'outOfStock' && item.projectedStock > 0) return false;
      if (statusFilter === 'expiring') {
        const expiry = parseSheetDate(item.earliestExpiry);
        if (!expiry || expiry.diff(today, 'day') > 30) return false;
      }
      return true;
    });

    return filtered.sort((a, b) => {
      if (sortBy === 'expiry') {
        const aExpiry = parseSheetDate(a.earliestExpiry);
        const bExpiry = parseSheetDate(b.earliestExpiry);
        if (!aExpiry && !bExpiry) return a.name.localeCompare(b.name, 'zh-Hant');
        if (!aExpiry) return 1;
        if (!bExpiry) return -1;
        return aExpiry.valueOf() - bExpiry.valueOf();
      }
      if (sortBy === 'stockAsc') return a.projectedStock - b.projectedStock;
      if (sortBy === 'stockDesc') return b.projectedStock - a.projectedStock;
      const categoryOrder = categories.indexOf(a.type) - categories.indexOf(b.type);
      if (categoryOrder !== 0) return categoryOrder;
      return a.name.localeCompare(b.name, 'zh-Hant');
    });
  }, [items, searchText, selectedCategory, statusFilter, sortBy, categories]);

  const groupedVisibleItems = useMemo(() => {
    const groups = new Map();
    visibleItems.slice(0, visibleItemCount).forEach((item) => {
      const group = groups.get(item.type) || [];
      group.push(item);
      groups.set(item.type, group);
    });
    return [...groups.entries()];
  }, [visibleItems, visibleItemCount]);

  const pendingSummary = useMemo(() => {
    const deductionCount = Object.values(pendingChanges.deductions).filter(
      (quantity) => Number(quantity) > 0,
    ).length;
    return {
      deductionCount,
      additionCount: pendingChanges.additions.length,
      total: deductionCount + pendingChanges.additions.length,
    };
  }, [pendingChanges]);

  const selectedBatchItem = items.find((item) => item.id === batchGoodsId) || null;
  // Hide exhausted batches, but keep one visible while it has a pending
  // deduction so the user can still undo that pending change.
  const selectedVisibleBatches = (selectedBatchItem?.batches || []).filter(
    (batch) => batch.quantity > 0 || (Number(pendingChanges.deductions[batch.id]) || 0) > 0,
  );
  const editingGoods = goodsData.find((goods) => goods.id === editingGoodsId) || null;

  const handleTodayClick = (setter) => () => setter(dayjs());

  const addPendingDeduction = useCallback((item) => {
    setPendingChanges((current) => {
      const deductions = { ...current.deductions };
      const batch = item.batches.find(
        (candidate) => candidate.quantity - (Number(deductions[candidate.id]) || 0) > 0,
      );
      if (!batch) return current;
      deductions[batch.id] = (Number(deductions[batch.id]) || 0) + 1;
      return { ...current, deductions };
    });
    setNotice('');
  }, []);

  const undoPendingDeduction = useCallback((item) => {
    setPendingChanges((current) => {
      const deductions = { ...current.deductions };
      // Undo from the latest-expiry batch first, mirroring addPendingDeduction.
      const batch = [...item.batches]
        .reverse()
        .find((candidate) => Number(deductions[candidate.id]) > 0);
      if (!batch) return current;
      deductions[batch.id] -= 1;
      if (deductions[batch.id] <= 0) delete deductions[batch.id];
      return { ...current, deductions };
    });
  }, []);

  const setBatchPendingDeduction = (batch, nextQuantity) => {
    const quantity = Math.max(0, Math.min(batch.quantity, Number(nextQuantity) || 0));
    setPendingChanges((current) => {
      const deductions = { ...current.deductions };
      if (quantity === 0) delete deductions[batch.id];
      else deductions[batch.id] = quantity;
      return { ...current, deductions };
    });
  };

  const addPendingAddition = useCallback(
    (item) => {
      setPendingChanges((current) => {
        const existingIndex = current.additions.findIndex(
          (addition) => addition.goodsId === item.id,
        );
        if (existingIndex >= 0) {
          const additions = current.additions.map((addition, index) =>
            index === existingIndex
              ? { ...addition, quantity: Number(addition.quantity || 0) + 1 }
              : addition,
          );
          return { ...current, additions };
        }

        return {
          ...current,
          additions: [
            ...current.additions,
            {
              clientId: createClientId(),
              goodsId: item.id,
              quantity: 1,
              unitPrice: item.latestBatch?.unitPrice ?? '',
              purchaseLocation:
                item.latestBatch?.purchaseLocation || locationOptions[0] || '',
              purchaseDate: dayjs().format(DATE_FORMAT),
              expirationDate: item.latestBatch?.expirationDate || '',
            },
          ],
        };
      });
      setNotice('');
    },
    [locationOptions],
  );

  const undoPendingAddition = useCallback((item) => {
    setPendingChanges((current) => {
      const additions = [...current.additions];
      for (let index = additions.length - 1; index >= 0; index -= 1) {
        if (additions[index].goodsId !== item.id) continue;
        if (Number(additions[index].quantity) > 1) {
          additions[index] = {
            ...additions[index],
            quantity: Number(additions[index].quantity) - 1,
          };
        } else {
          additions.splice(index, 1);
        }
        break;
      }
      return { ...current, additions };
    });
  }, []);

  const updateAddition = (clientId, patch) => {
    setPendingChanges((current) => ({
      ...current,
      additions: current.additions.map((addition) =>
        addition.clientId === clientId ? { ...addition, ...patch } : addition,
      ),
    }));
  };

  const removeAddition = (clientId) => {
    setPendingChanges((current) => ({
      ...current,
      additions: current.additions.filter((addition) => addition.clientId !== clientId),
    }));
  };

  const splitAddition = (addition) => {
    setPendingChanges((current) => ({
      ...current,
      additions: [
        ...current.additions,
        { ...addition, clientId: createClientId(), quantity: 1 },
      ],
    }));
  };

  const applyCommonPurchaseDetails = () => {
    setPendingChanges((current) => ({
      ...current,
      additions: current.additions.map((addition) => ({
        ...addition,
        purchaseLocation: commonPurchaseLocation || addition.purchaseLocation,
        purchaseDate: commonPurchaseDate
          ? commonPurchaseDate.format(DATE_FORMAT)
          : addition.purchaseDate,
      })),
    }));
  };

  const openReview = () => {
    const firstAddition = pendingChanges.additions[0];
    setCommonPurchaseLocation(firstAddition?.purchaseLocation || locationOptions[0] || '');
    setCommonPurchaseDate(
      parseSheetDate(firstAddition?.purchaseDate) || dayjs(),
    );
    setApplyError('');
    setReviewOpen(true);
  };

  const applyPendingChanges = async () => {
    setApplyError('');

    for (const addition of pendingChanges.additions) {
      const goods = goodsData.find((candidate) => candidate.id === addition.goodsId);
      if (!goods) {
        setApplyError('有待新增物品已不存在，請移除後再試。');
        return;
      }
      if (!Number.isInteger(Number(addition.quantity)) || Number(addition.quantity) <= 0) {
        setApplyError(`「${goods.name}」數量必須大於 0。`);
        return;
      }
      if (addition.unitPrice === '' || Number(addition.unitPrice) < 0) {
        setApplyError(`請填「${goods.name}」單價。`);
        return;
      }
      if (!addition.purchaseLocation) {
        setApplyError(`請揀「${goods.name}」購買地點。`);
        return;
      }
      if (!parseSheetDate(addition.purchaseDate)) {
        setApplyError(`請填「${goods.name}」購買日期。`);
        return;
      }
      if (addition.expirationDate && !parseSheetDate(addition.expirationDate)) {
        setApplyError(`「${goods.name}」到期日格式不正確。`);
        return;
      }
    }

    const payload = {
      deductions: pendingChanges.deductions,
      additions: pendingChanges.additions.map((addition) => ({
        clientId: addition.clientId,
        goodsId: addition.goodsId,
        quantity: Number(addition.quantity),
        unitPrice: Number(addition.unitPrice),
        purchaseLocation: addition.purchaseLocation,
        purchaseDate: addition.purchaseDate,
        expirationDate: addition.expirationDate || '',
      })),
    };

    // Reuse the same requestId only when retrying exactly the same payload.
    const payloadKey = JSON.stringify(payload);
    let savedRequest = null;
    try {
      savedRequest = JSON.parse(localStorage.getItem(REQUEST_STORAGE_KEY) || 'null');
    } catch {
      savedRequest = null;
    }
    const requestId =
      savedRequest?.payloadKey === payloadKey && savedRequest?.requestId
        ? savedRequest.requestId
        : createClientId();
    localStorage.setItem(
      REQUEST_STORAGE_KEY,
      JSON.stringify({ requestId, payloadKey }),
    );

    setIsApplying(true);
    try {
      const response = await fetch('/api/apply-changes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, ...payload }),
      });
      const result = await readJsonResponse(response);

      if (result.duplicate) {
        // The server already applied this exact request; reload to get its result.
        loadSheetDataForReading();
      } else {
        const updatedById = new Map(
          (result.updatedBatches || []).map((batch) => [String(batch.id), batch]),
        );
        setInventoryData((current) => [
          ...current.map((batch) => {
            const updated = updatedById.get(batch.id);
            return updated ? { ...batch, quantity: Number(updated.quantity) || 0 } : batch;
          }),
          ...(result.addedBatches || []).map((batch) => ({
            id: String(batch.id),
            goodsId: String(batch.goodsId),
            itemType: batch.itemType,
            itemName: batch.itemName,
            quantity: Number(batch.quantity) || 0,
            unitPrice: Number(batch.unitPrice) || 0,
            purchaseLocation: batch.purchaseLocation || '',
            purchaseDate: batch.purchaseDate || '',
            expirationDate: batch.expirationDate || '',
          })),
        ]);
      }

      setPendingChanges(emptyPending());
      localStorage.removeItem(REQUEST_STORAGE_KEY);
      setReviewOpen(false);
      setNotice('已確定執行，庫存已更新。');
    } catch (err) {
      setApplyError(err.message || '提交失敗，待確認變更已保留。');
    } finally {
      setIsApplying(false);
    }
  };

  const loadLogs = useCallback(() => {
    if (!window.gapi?.client?.sheets) return;
    setLogsLoading(true);
    window.gapi.client.sheets.spreadsheets.values
      .get({ spreadsheetId: SPREADSHEET_ID, range: 'ActionLog!A2:F' })
      .then((response) => {
        const rows = response.result.values || [];
        setLogs(
          rows
            .map((row, index) => ({
              id: index,
              timestamp: row[0] || '',
              action: row[1] || '',
              itemTypeId: row[2] || '',
              itemName: row[3] || '',
              quantity: row[4] || '',
              newQuantity: row[5] || '',
            }))
            .reverse(),
        );
        setVisibleLogCount(10);
      })
      .catch((err) => {
        console.error('Error loading logs:', err);
        setNotice('操作紀錄載入失敗。');
      })
      .finally(() => setLogsLoading(false));
  }, []);

  const openImageEditor = (goods) => {
    setEditingGoodsId(goods.id);
    setImageUrlDraft(goods.imageUrl || '');
    setManageError('');
  };

  const chooseImageFile = (goodsId) => {
    uploadGoodsIdRef.current = goodsId;
    fileInputRef.current?.click();
  };

  const handleImageFile = async (event) => {
    const file = event.target.files?.[0];
    const goodsId = uploadGoodsIdRef.current;
    event.target.value = '';
    if (!file || !goodsId) return;

    setManageBusy(true);
    setManageError('');
    try {
      let compressed = file;
      try {
        compressed = await compressImage(file);
      } catch (compressionError) {
        // Some phone photo formats cannot be decoded by canvas; upload the
        // original and let the server validate or convert it.
        console.warn('Image compression skipped:', compressionError);
      }
      // Send JSON + base64 instead of multipart: the compressed image is
      // small, and plain Vercel Node functions reliably expose parsed JSON
      // as req.body (multipart raw streams were empty under vercel dev).
      const imageBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.onerror = () => reject(new Error('無法讀取圖片'));
        reader.readAsDataURL(compressed);
      });

      // The upload API stores the file (Drive or Vercel Blob) and writes
      // the returned URL to GoodsID column D.
      const response = await fetch('/api/upload-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goodsId,
          filename: compressed.name || file.name || 'image.webp',
          contentType: compressed.type || file.type || 'image/webp',
          imageBase64,
        }),
      });
      const result = await readJsonResponse(response);
      if (!result.imageUrl) throw new Error('上傳成功，但伺服器沒有回傳圖片連結');

      setGoodsData((current) =>
        current.map((goods) =>
          goods.id === goodsId ? { ...goods, imageUrl: result.imageUrl } : goods,
        ),
      );
      setImageUrlDraft(result.imageUrl);
      setNotice('物品圖片已更新。');
    } catch (err) {
      setManageError(err.message || '圖片上傳失敗');
    } finally {
      setManageBusy(false);
    }
  };

  const saveImageUrl = async () => {
    if (!editingGoods) return;
    setManageBusy(true);
    setManageError('');
    try {
      const response = await fetch('/api/manage-goods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update-image',
          goodsId: editingGoods.id,
          imageUrl: imageUrlDraft.trim(),
        }),
      });
      await readJsonResponse(response);
      setGoodsData((current) =>
        current.map((goods) =>
          goods.id === editingGoods.id
            ? { ...goods, imageUrl: imageUrlDraft.trim() }
            : goods,
        ),
      );
      setNotice(imageUrlDraft.trim() ? '圖片連結已儲存。' : '物品圖片已移除。');
    } catch (err) {
      setManageError(err.message || '圖片連結儲存失敗');
    } finally {
      setManageBusy(false);
    }
  };

  const createGoods = async () => {
    if (!newGoodsType.trim() || !newGoodsName.trim()) {
      setManageError('請填物品種類和物品名稱。');
      return;
    }
    setManageBusy(true);
    setManageError('');
    try {
      const response = await fetch('/api/manage-goods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create-goods',
          type: newGoodsType.trim(),
          name: newGoodsName.trim(),
          imageUrl: '',
        }),
      });
      const result = await readJsonResponse(response);
      if (!result.goods?.id) throw new Error('伺服器沒有回傳新物品資料');
      setGoodsData((current) => [...current, result.goods]);
      setSelectedCategory(result.goods.type);
      setNewGoodsName('');
      setNotice(`已新增「${result.goods.name}」，種類ID已自動產生。`);
    } catch (err) {
      setManageError(err.message || '新增物品失敗');
    } finally {
      setManageBusy(false);
    }
  };

  const createLocation = async () => {
    const location = newLocation.trim();
    if (!location) return;
    setManageBusy(true);
    setManageError('');
    try {
      const response = await fetch('/api/manage-goods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add-location', location }),
      });
      await readJsonResponse(response);
      setLocationOptions((current) =>
        current.includes(location) ? current : [...current, location],
      );
      setNewLocation('');
      setNotice(`已新增購買地點「${location}」。`);
    } catch (err) {
      setManageError(err.message || '新增購買地點失敗');
    } finally {
      setManageBusy(false);
    }
  };

  const renderItemCard = (item) => {
    const expiry = parseSheetDate(item.earliestExpiry);
    const expiryDays = expiry ? expiry.diff(dayjs().startOf('day'), 'day') : null;
    const pendingText = [
      item.pendingDeduction ? `待扣-${item.pendingDeduction}` : '',
      item.pendingAddition ? `待加+${item.pendingAddition}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <Card
        key={item.id}
        variant="outlined"
        sx={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        <Box sx={{ position: 'relative', aspectRatio: '4 / 3', bgcolor: 'grey.100' }}>
          {item.imageUrl ? (
            <Box
              component="img"
              src={item.imageUrl}
              alt={item.name}
              loading="lazy"
              sx={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
            />
          ) : (
            <Box
              sx={{
                width: '100%',
                height: '100%',
                display: 'grid',
                placeItems: 'center',
                color: 'text.secondary',
                fontSize: 40,
                fontWeight: 800,
              }}
            >
              {item.name.slice(0, 1) || '?'}
            </Box>
          )}
          <Button
            size="small"
            variant="contained"
            color="inherit"
            onClick={() => openImageEditor(item)}
            sx={{ position: 'absolute', top: 8, right: 8, minWidth: 0, px: 1 }}
          >
            編輯圖片
          </Button>
        </Box>

        <CardContent sx={{ flex: 1, display: 'flex', flexDirection: 'column', p: 1.5 }}>
          <Typography fontWeight={800} noWrap title={item.name}>
            {item.name}
          </Typography>
          <Typography
            variant="body2"
            color={expiryDays !== null && expiryDays <= 30 ? 'warning.main' : 'text.secondary'}
            sx={{ minHeight: 40 }}
          >
            {item.earliestExpiry ? `最早到期 ${item.earliestExpiry}` : '未有到期日'}
            <br />
            {item.latestBatch
              ? `${item.latestBatch.purchaseLocation || '未記錄地點'} $${item.latestBatch.unitPrice}`
              : '未有購入紀錄'}
          </Typography>

          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: '42px 1fr 42px',
              gap: 0.75,
              alignItems: 'center',
              mt: 'auto',
            }}
          >
            <Button
              variant="outlined"
              aria-label={`扣減${item.name}`}
              disabled={item.projectedStock <= 0}
              onClick={(event) => {
                if (event.altKey) undoPendingDeduction(item);
                else addPendingDeduction(item);
              }}
              sx={{ minWidth: 0, height: 42, fontSize: 22 }}
            >
              −
            </Button>
            <Box sx={{ textAlign: 'center' }}>
              <Typography fontSize={21} fontWeight={850} lineHeight={1.1}>
                {item.projectedStock}
              </Typography>
              <Typography variant="caption" color="primary" sx={{ minHeight: 16, display: 'block' }}>
                {pendingText || `現有 ${item.stock}`}
              </Typography>
            </Box>
            <Button
              variant="outlined"
              aria-label={`新增${item.name}`}
              onClick={(event) => {
                if (event.altKey) undoPendingAddition(item);
                else addPendingAddition(item);
              }}
              sx={{ minWidth: 0, height: 42, fontSize: 22 }}
            >
              +
            </Button>
          </Box>

          {(item.pendingDeduction > 0 || item.pendingAddition > 0) && (
            <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
              {item.pendingDeduction > 0 && (
                <Button size="small" fullWidth onClick={() => undoPendingDeduction(item)}>
                  撤回扣減
                </Button>
              )}
              {item.pendingAddition > 0 && (
                <Button size="small" fullWidth onClick={() => undoPendingAddition(item)}>
                  撤回新增
                </Button>
              )}
            </Stack>
          )}

          <Button
            fullWidth
            onClick={() => setBatchGoodsId(item.id)}
            sx={{ mt: 1, borderTop: 1, borderColor: 'divider', borderRadius: 0 }}
          >
            查看批次紀錄
          </Button>
        </CardContent>
      </Card>
    );
  };

  if (showToBuyList) {
    return (
      <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale="zh-cn">
        <ToBuyList onBack={() => setShowToBuyList(false)} />
      </LocalizationProvider>
    );
  }

  return (
    <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale="zh-cn">
      <Box sx={{ minHeight: '100vh', bgcolor: 'grey.100', pb: pendingSummary.total ? 11 : 3 }}>
        <Container maxWidth="lg" sx={{ py: 2 }}>
          <Paper elevation={3} sx={{ p: { xs: 1.5, sm: 2.5 }, borderRadius: 2 }}>
            <Box
              sx={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 1,
                mb: 2,
              }}
            >
              <Stack direction="row" spacing={1.5} alignItems="center" sx={{ minWidth: 0 }}>
                <Avatar src="/favicon.png" alt="Logo" variant="square" sx={{ width: 40, height: 40 }} />
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="h5" fontWeight={850} noWrap>
                    家居庫存
                  </Typography>
                </Box>
              </Stack>

              <Stack direction="row" spacing={1} flexWrap="wrap" justifyContent="flex-end">
                <Button
                  variant="outlined"
                  color="success"
                  onClick={() => {
                    setOpenLogDrawer(true);
                    loadLogs();
                  }}
                >
                  查看紀錄
                </Button>
                <Button variant="outlined" color="secondary" onClick={() => setShowToBuyList(true)}>
                  待買清單
                </Button>
                <Button variant="contained" onClick={() => setManageOpen(true)}>
                  ⚙ 管理
                </Button>
              </Stack>
            </Box>

            {notice && (
              <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice('')}>
                {notice}
              </Alert>
            )}

            <Paper
              variant="outlined"
              sx={{
                position: 'sticky',
                top: 0,
                zIndex: 5,
                p: 1.5,
                mb: 2,
                bgcolor: 'background.paper',
              }}
            >
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5}>
                <TextField
                  fullWidth
                  label="搜尋物品名稱"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                />
                <FormControl sx={{ minWidth: { md: 170 } }}>
                  <InputLabel id="status-filter-label">狀態</InputLabel>
                  <Select
                    labelId="status-filter-label"
                    label="狀態"
                    value={statusFilter}
                    onChange={(event) => setStatusFilter(event.target.value)}
                  >
                    <MenuItem value="all">全部狀態</MenuItem>
                    <MenuItem value="inStock">有存貨</MenuItem>
                    <MenuItem value="lowStock">低存貨</MenuItem>
                    <MenuItem value="outOfStock">已用完</MenuItem>
                    <MenuItem value="expiring">30日內到期</MenuItem>
                  </Select>
                </FormControl>
                <FormControl sx={{ minWidth: { md: 170 } }}>
                  <InputLabel id="sort-label">排序</InputLabel>
                  <Select
                    labelId="sort-label"
                    label="排序"
                    value={sortBy}
                    onChange={(event) => setSortBy(event.target.value)}
                  >
                    <MenuItem value="category">種類及名稱</MenuItem>
                    <MenuItem value="expiry">最早到期</MenuItem>
                    <MenuItem value="stockAsc">存貨少至多</MenuItem>
                    <MenuItem value="stockDesc">存貨多至少</MenuItem>
                  </Select>
                </FormControl>
              </Stack>

              <Stack
                direction="row"
                spacing={1}
                sx={{ mt: 1.5, overflowX: 'auto', pb: 0.5 }}
              >
                {['全部', ...categories].map((category) => (
                  <Chip
                    key={category}
                    label={category}
                    clickable
                    color={selectedCategory === category ? 'primary' : 'default'}
                    variant={selectedCategory === category ? 'filled' : 'outlined'}
                    onClick={() => setSelectedCategory(category)}
                    sx={{ flex: 'none' }}
                  />
                ))}
              </Stack>
            </Paper>

            {loading ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', my: 6 }}>
                <CircularProgress />
              </Box>
            ) : error ? (
              <Alert severity="error">{error}</Alert>
            ) : visibleItems.length === 0 ? (
              <Typography align="center" color="text.secondary" sx={{ py: 6 }}>
                搵唔到符合條件嘅物品
              </Typography>
            ) : (
              <>
                {groupedVisibleItems.map(([category, categoryItems]) => (
                  <Box key={category} sx={{ mb: 3 }}>
                    <Stack
                      direction="row"
                      justifyContent="space-between"
                      alignItems="baseline"
                      sx={{ mb: 1.25 }}
                    >
                      <Typography variant="h6" fontWeight={850}>
                        {category}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        {categoryItems.length} 件物品
                      </Typography>
                    </Stack>
                    <Box
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: {
                          xs: 'repeat(2, minmax(0, 1fr))',
                          md: 'repeat(4, minmax(0, 1fr))',
                        },
                        gap: 1.25,
                      }}
                    >
                      {categoryItems.map(renderItemCard)}
                    </Box>
                  </Box>
                ))}

                {visibleItemCount < visibleItems.length && (
                  <Button
                    fullWidth
                    variant="outlined"
                    onClick={() => setVisibleItemCount((count) => count + PAGE_SIZE)}
                  >
                    顯示更多（尚有 {visibleItems.length - visibleItemCount} 件）
                  </Button>
                )}
              </>
            )}
          </Paper>
        </Container>

        {pendingSummary.total > 0 && (
          <Paper
            elevation={8}
            sx={{
              position: 'fixed',
              left: 12,
              right: 12,
              bottom: 12,
              zIndex: 20,
              maxWidth: 900,
              mx: 'auto',
              p: 1.5,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 2,
            }}
          >
            <Box>
              <Typography fontWeight={850}>{pendingSummary.total} 項待確認變更</Typography>
              <Typography variant="body2" color="text.secondary">
                扣減 {pendingSummary.deductionCount} 批 · 新增 {pendingSummary.additionCount} 批
              </Typography>
            </Box>
            <Stack direction="row" spacing={1}>
              <Button
                color="inherit"
                onClick={() => {
                  setPendingChanges(emptyPending());
                  localStorage.removeItem(REQUEST_STORAGE_KEY);
                }}
              >
                全部撤回
              </Button>
              <Button variant="contained" onClick={openReview}>
                {pendingSummary.additionCount ? '填購入資料並確定' : '查看並確定'}
              </Button>
            </Stack>
          </Paper>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={handleImageFile}
        />

        {/* Confirm pending deductions and new purchase batches. */}
        <Drawer anchor="bottom" open={reviewOpen} onClose={() => setReviewOpen(false)}>
          <Box sx={{ width: 'min(760px, 100vw)', maxWidth: '100vw', boxSizing: 'border-box', overflowX: 'hidden', mx: 'auto', p: 2, maxHeight: '90vh', overflowY: 'auto' }}>
            <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
              <Box>
                <Typography variant="h6" fontWeight={850}>
                  確認變更
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  新增數量會建立新批次；批次ID、種類及種類ID由系統自動配對。
                </Typography>
              </Box>
              <Button onClick={() => setReviewOpen(false)}>稍後填</Button>
            </Stack>

            {applyError && (
              <Alert severity="error" sx={{ mt: 2 }}>
                {applyError}
              </Alert>
            )}

            {Object.entries(pendingChanges.deductions).length > 0 && (
              <Box sx={{ mt: 2 }}>
                <Typography fontWeight={800}>待扣減批次</Typography>
                {Object.entries(pendingChanges.deductions).map(([batchId, quantity]) => {
                  const batch = inventoryData.find((candidate) => candidate.id === batchId);
                  if (!batch) return null;
                  return (
                    <Stack
                      key={batchId}
                      direction="row"
                      justifyContent="space-between"
                      alignItems="center"
                      sx={{ py: 1, borderBottom: 1, borderColor: 'divider' }}
                    >
                      <Box>
                        <Typography>
                          {batch.itemName}：{batch.quantity} → {batch.quantity - quantity}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          批次 {batch.id} · 到期 {batch.expirationDate || '未記錄'}
                        </Typography>
                      </Box>
                      <Button
                        size="small"
                        onClick={() => setBatchPendingDeduction(batch, quantity - 1)}
                      >
                        撤回1件
                      </Button>
                    </Stack>
                  );
                })}
              </Box>
            )}

            {pendingChanges.additions.length > 0 && (
              <Paper variant="outlined" sx={{ p: 1.5, mt: 2 }}>
                <Typography fontWeight={800} sx={{ mb: 1.5 }}>
                  共同購入資料
                </Typography>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
                  <FormControl fullWidth>
                    <InputLabel id="common-location-label">邊度買</InputLabel>
                    <Select
                      labelId="common-location-label"
                      label="邊度買"
                      value={commonPurchaseLocation}
                      onChange={(event) => setCommonPurchaseLocation(event.target.value)}
                    >
                      {locationOptions.map((location) => (
                        <MenuItem key={location} value={location}>
                          {location}
                        </MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                  <DatePicker
                    label="購買日期"
                    value={commonPurchaseDate}
                    onChange={setCommonPurchaseDate}
                    format={DATE_FORMAT}
                    slots={{ calendarHeader: CustomCalendarHeader }}
                    slotProps={{
                      calendarHeader: {
                        onTodayClick: handleTodayClick(setCommonPurchaseDate),
                      },
                      textField: { fullWidth: true },
                    }}
                  />
                  <Button variant="outlined" onClick={applyCommonPurchaseDetails}>
                    套用到全部
                  </Button>
                </Stack>
              </Paper>
            )}

            <Stack spacing={2} sx={{ mt: 2 }}>
              {pendingChanges.additions.map((addition) => {
                const goods = goodsData.find((candidate) => candidate.id === addition.goodsId);
                if (!goods) return null;
                const purchaseDate = parseSheetDate(addition.purchaseDate);
                const expirationDate = parseSheetDate(addition.expirationDate);

                return (
                  <Paper key={addition.clientId} variant="outlined" sx={{ p: 1.5 }}>
                    <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
                      <Box>
                        <Typography fontWeight={850}>
                          {goods.name} +{addition.quantity}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          {goods.type} · 種類ID {goods.id}（自動配對）
                        </Typography>
                      </Box>
                      <Stack direction="row">
                        <Button size="small" onClick={() => splitAddition(addition)}>
                          拆分批次
                        </Button>
                        <Button size="small" color="error" onClick={() => removeAddition(addition.clientId)}>
                          移除
                        </Button>
                      </Stack>
                    </Stack>

                    <Box
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)' },
                        gap: 1.5,
                        mt: 1.5,
                      }}
                    >
                      <TextField
                        label="數量"
                        type="number"
                        value={addition.quantity}
                        inputProps={{ min: 1, inputMode: 'numeric' }}
                        onChange={(event) =>
                          updateAddition(addition.clientId, {
                            quantity: Number(event.target.value) || '',
                          })
                        }
                      />
                      <TextField
                        label="單價"
                        type="number"
                        value={addition.unitPrice}
                        inputProps={{ min: 0, step: '0.1', inputMode: 'decimal' }}
                        InputProps={{
                          startAdornment: <InputAdornment position="start">$</InputAdornment>,
                        }}
                        onChange={(event) =>
                          updateAddition(addition.clientId, { unitPrice: event.target.value })
                        }
                      />
                      <FormControl fullWidth>
                        <InputLabel id={`location-${addition.clientId}`}>邊度買</InputLabel>
                        <Select
                          labelId={`location-${addition.clientId}`}
                          label="邊度買"
                          value={addition.purchaseLocation || ''}
                          onChange={(event) =>
                            updateAddition(addition.clientId, {
                              purchaseLocation: event.target.value,
                            })
                          }
                        >
                          {locationOptions.map((location) => (
                            <MenuItem key={location} value={location}>
                              {location}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <DatePicker
                        label="購買日期"
                        value={purchaseDate}
                        onChange={(value) =>
                          updateAddition(addition.clientId, {
                            purchaseDate: formatSheetDate(value),
                          })
                        }
                        format={DATE_FORMAT}
                        slots={{ calendarHeader: CustomCalendarHeader }}
                        slotProps={{
                          calendarHeader: {
                            onTodayClick: () =>
                              updateAddition(addition.clientId, {
                                purchaseDate: dayjs().format(DATE_FORMAT),
                              }),
                          },
                          textField: { fullWidth: true },
                        }}
                      />
                      <DatePicker
                        label="到期日"
                        value={expirationDate}
                        onChange={(value) =>
                          updateAddition(addition.clientId, {
                            expirationDate: formatSheetDate(value),
                          })
                        }
                        format={DATE_FORMAT}
                        slots={{ calendarHeader: CustomCalendarHeader }}
                        slotProps={{
                          calendarHeader: {
                            onTodayClick: () =>
                              updateAddition(addition.clientId, {
                                expirationDate: dayjs().format(DATE_FORMAT),
                              }),
                          },
                          textField: { fullWidth: true },
                        }}
                      />
                      <Stack direction="row" spacing={0.75} flexWrap="wrap" alignItems="center">
                        {[1, 3, 6, 12].map((months) => (
                          <Chip
                            key={months}
                            label={`+${months === 12 ? '1年' : `${months}個月`}`}
                            clickable
                            onClick={() =>
                              updateAddition(addition.clientId, {
                                expirationDate: (purchaseDate || dayjs())
                                  .add(months, 'month')
                                  .format(DATE_FORMAT),
                              })
                            }
                          />
                        ))}
                        <Chip
                          label="無到期日"
                          clickable
                          onClick={() =>
                            updateAddition(addition.clientId, { expirationDate: '' })
                          }
                        />
                      </Stack>
                    </Box>
                  </Paper>
                );
              })}
            </Stack>

            <Button
              fullWidth
              size="large"
              variant="contained"
              disabled={isApplying || pendingSummary.total === 0}
              onClick={applyPendingChanges}
              sx={{ mt: 2.5 }}
            >
              {isApplying ? <CircularProgress size={24} /> : '確定執行'}
            </Button>
          </Box>
        </Drawer>

        {/* Batch records for one goods item. */}
        <Drawer
          anchor="bottom"
          open={Boolean(selectedBatchItem)}
          onClose={() => setBatchGoodsId(null)}
        >
          {selectedBatchItem && (
            <Box sx={{ width: 'min(720px, 100vw)', maxWidth: '100vw', boxSizing: 'border-box', overflowX: 'hidden', mx: 'auto', p: 2, maxHeight: '88vh', overflowY: 'auto' }}>
              <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
                <Box>
                  <Typography variant="h6" fontWeight={850}>
                    {selectedBatchItem.name}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {selectedBatchItem.type} · 現有 {selectedBatchItem.stock} 件 · 確認後{' '}
                    {selectedBatchItem.projectedStock} 件
                  </Typography>
                </Box>
                <Button onClick={() => setBatchGoodsId(null)}>關閉</Button>
              </Stack>

              {selectedVisibleBatches.length === 0 ? (
                <Typography color="text.secondary" sx={{ py: 4 }} align="center">
                  未有尚有存貨的購入批次
                </Typography>
              ) : (
                selectedVisibleBatches.map((batch) => {
                  const pending = Number(pendingChanges.deductions[batch.id]) || 0;
                  return (
                    <Stack
                      key={batch.id}
                      direction={{ xs: 'column', sm: 'row' }}
                      justifyContent="space-between"
                      gap={1}
                      sx={{ py: 1.5, borderBottom: 1, borderColor: 'divider' }}
                    >
                      <Box>
                        <Typography fontWeight={800}>
                          {batch.id} · {batch.purchaseDate || '未記錄日期'} ·{' '}
                          {batch.purchaseLocation || '未記錄地點'}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          ${batch.unitPrice} · 到期 {batch.expirationDate || '未記錄'} · 剩{' '}
                          {batch.quantity} 件
                          {pending ? ` · 待扣 ${pending} 件` : ''}
                        </Typography>
                      </Box>
                      <Stack direction="row" spacing={1}>
                        <Button
                          size="small"
                          variant="outlined"
                          disabled={pending <= 0}
                          onClick={() => setBatchPendingDeduction(batch, pending - 1)}
                        >
                          撤回扣減
                        </Button>
                        <Button
                          size="small"
                          variant="outlined"
                          color="error"
                          disabled={batch.quantity - pending <= 0}
                          onClick={() => setBatchPendingDeduction(batch, pending + 1)}
                        >
                          指定扣此批
                        </Button>
                      </Stack>
                    </Stack>
                  );
                })
              )}
            </Box>
          )}
        </Drawer>

        {/* Simple admin: images, new goods and purchase locations. */}
        <Drawer anchor="right" open={manageOpen} onClose={() => setManageOpen(false)}>
          <Box sx={{ width: { xs: '100vw', sm: 520 }, maxWidth: '100vw', boxSizing: 'border-box', overflowX: 'hidden', p: 2, height: '100%', overflowY: 'auto' }}>
            <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
              <Box>
                <Typography variant="h6" fontWeight={850}>
                  物品管理
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  簡單後台 · 補圖片、新增物品及購買地點
                </Typography>
              </Box>
              <Button color="error" onClick={() => setManageOpen(false)}>
                關閉
              </Button>
            </Stack>

            {manageError && (
              <Alert severity="error" sx={{ mt: 2 }}>
                {manageError}
              </Alert>
            )}

            <Stack direction="row" spacing={1} sx={{ mt: 2, overflowX: 'auto' }}>
              {[
                ['missing', '未有圖片'],
                ['all', '全部物品'],
                ...categories.map((category) => [category, category]),
              ].map(([value, label]) => (
                <Chip
                  key={value}
                  label={label}
                  clickable
                  color={manageFilter === value ? 'primary' : 'default'}
                  variant={manageFilter === value ? 'filled' : 'outlined'}
                  onClick={() => setManageFilter(value)}
                  sx={{ flex: 'none' }}
                />
              ))}
            </Stack>

            <Paper variant="outlined" sx={{ mt: 2, overflow: 'hidden' }}>
              {goodsData
                .filter((goods) => {
                  if (manageFilter === 'missing') return !goods.imageUrl;
                  if (manageFilter === 'all') return true;
                  return goods.type === manageFilter;
                })
                .map((goods, index) => (
                  <Stack
                    key={goods.id}
                    direction="row"
                    spacing={1.5}
                    alignItems="center"
                    sx={{
                      p: 1.25,
                      borderTop: index ? 1 : 0,
                      borderColor: 'divider',
                    }}
                  >
                    <Avatar
                      src={goods.imageUrl || undefined}
                      variant="rounded"
                      sx={{ width: 64, height: 48 }}
                    >
                      {goods.name.slice(0, 1)}
                    </Avatar>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography fontWeight={800} noWrap>
                        {goods.name}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        {goods.type} · 種類ID {goods.id}
                      </Typography>
                    </Box>
                    <Button
                      size="small"
                      variant="outlined"
                      disabled={manageBusy}
                      onClick={() => chooseImageFile(goods.id)}
                    >
                      {goods.imageUrl ? '更換圖片' : '上傳圖片'}
                    </Button>
                    <Button size="small" onClick={() => openImageEditor(goods)}>
                      連結
                    </Button>
                  </Stack>
                ))}
            </Paper>

            <Divider sx={{ my: 3 }} />
            <Typography fontWeight={850}>新增物品</Typography>
            <Stack spacing={1.5} sx={{ mt: 1.5 }}>
              <TextField
                label="物品種類"
                value={newGoodsType}
                onChange={(event) => setNewGoodsType(event.target.value)}
                helperText="可填現有種類或新種類"
              />
              <TextField
                label="物品名稱"
                value={newGoodsName}
                onChange={(event) => setNewGoodsName(event.target.value)}
              />
              <Button variant="contained" disabled={manageBusy} onClick={createGoods}>
                新增物品（種類ID自動產生）
              </Button>
            </Stack>

            <Divider sx={{ my: 3 }} />
            <Typography fontWeight={850}>新增購買地點</Typography>
            <Stack direction="row" spacing={1.5} sx={{ mt: 1.5 }}>
              <TextField
                fullWidth
                label="購買地點"
                value={newLocation}
                onChange={(event) => setNewLocation(event.target.value)}
              />
              <Button variant="outlined" disabled={manageBusy} onClick={createLocation}>
                新增
              </Button>
            </Stack>
          </Box>
        </Drawer>

        {/* Edit one item image from its card or from admin. */}
        <Drawer
          anchor="bottom"
          open={Boolean(editingGoods)}
          onClose={() => setEditingGoodsId(null)}
        >
          {editingGoods && (
            <Box sx={{ width: 'min(620px, 100vw)', maxWidth: '100vw', boxSizing: 'border-box', overflowX: 'hidden', mx: 'auto', p: 2, maxHeight: '90vh', overflowY: 'auto' }}>
              <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
                <Box>
                  <Typography variant="h6" fontWeight={850}>
                    編輯圖片
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {editingGoods.type} · {editingGoods.name} · 種類ID {editingGoods.id}
                  </Typography>
                </Box>
                <Button onClick={() => setEditingGoodsId(null)}>關閉</Button>
              </Stack>

              {manageError && (
                <Alert severity="error" sx={{ mt: 2 }}>
                  {manageError}
                </Alert>
              )}

              {editingGoods.imageUrl && (
                <Box
                  component="img"
                  src={editingGoods.imageUrl}
                  alt={editingGoods.name}
                  sx={{
                    width: '100%',
                    aspectRatio: '4 / 3',
                    objectFit: 'contain',
                    bgcolor: 'grey.100',
                    borderRadius: 2,
                    mt: 2,
                  }}
                />
              )}

              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 2 }}>
                <Button
                  fullWidth
                  variant="contained"
                  disabled={manageBusy}
                  onClick={() => chooseImageFile(editingGoods.id)}
                >
                  影相或揀相片
                </Button>
                <Button
                  fullWidth
                  variant="outlined"
                  color="error"
                  disabled={manageBusy || !editingGoods.imageUrl}
                  onClick={() => {
                    setImageUrlDraft('');
                  }}
                >
                  移除圖片
                </Button>
              </Stack>

              <TextField
                fullWidth
                label="圖片連結"
                value={imageUrlDraft}
                onChange={(event) => setImageUrlDraft(event.target.value)}
                helperText="上傳相片後會自動填入；亦可貼上現有圖片連結。清空後按儲存即移除。"
                sx={{ mt: 2 }}
              />
              <Button
                fullWidth
                size="large"
                variant="contained"
                disabled={manageBusy}
                onClick={saveImageUrl}
                sx={{ mt: 2 }}
              >
                {manageBusy ? <CircularProgress size={24} /> : '儲存圖片'}
              </Button>
            </Box>
          )}
        </Drawer>

        {/* Action log is loaded only when opened. */}
        <Drawer anchor="right" open={openLogDrawer} onClose={() => setOpenLogDrawer(false)}>
          <Box
            sx={{ width: { xs: '100vw', sm: 380 }, maxWidth: '100vw', boxSizing: 'border-box', overflowX: 'hidden', p: 2, height: '100%', overflowY: 'auto' }}
            onScroll={(event) => {
              const element = event.currentTarget;
              const nearBottom =
                element.scrollHeight - element.scrollTop <= element.clientHeight + 40;
              if (nearBottom && visibleLogCount < logs.length) {
                setVisibleLogCount((count) => count + 10);
              }
            }}
          >
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 2 }}>
              <Typography variant="h6" fontWeight={850}>
                操作紀錄
              </Typography>
              <Button color="error" onClick={() => setOpenLogDrawer(false)}>
                關閉
              </Button>
            </Stack>

            {logsLoading ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', my: 5 }}>
                <CircularProgress />
              </Box>
            ) : logs.length === 0 ? (
              <Typography align="center" color="text.secondary">
                尚無紀錄
              </Typography>
            ) : (
              logs.slice(0, visibleLogCount).map((log) => (
                <Card key={log.id} variant="outlined" sx={{ mb: 1.5 }}>
                  <CardContent>
                    <Typography variant="body2" color="text.secondary">
                      {log.timestamp}
                    </Typography>
                    <Typography
                      fontWeight={800}
                      color={
                        log.action.includes('新增')
                          ? 'success.main'
                          : log.action.includes('扣減')
                            ? 'error.main'
                            : 'warning.main'
                      }
                    >
                      動作：{log.action}
                    </Typography>
                    <Typography>
                      物品：{log.itemName}（種類ID：{log.itemTypeId}）
                    </Typography>
                    <Typography variant="body2">數量：{log.quantity}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      新狀態：{log.newQuantity}
                    </Typography>
                  </CardContent>
                </Card>
              ))
            )}
          </Box>
        </Drawer>
      </Box>
    </LocalizationProvider>
  );
}

export default HomePage;
