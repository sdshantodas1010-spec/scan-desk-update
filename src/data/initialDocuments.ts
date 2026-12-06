import { ScanDocument } from '../types/scanner';
import { DEFAULT_WATERMARK } from '../utils/imageProcessing';

const NOW = Date.now();

export const INITIAL_DOCUMENTS: ScanDocument[] = [
  {
    id: 'doc-sample-invoice',
    title: 'Alpha Consulting Invoice AC10452',
    category: 'Receipts',
    createdAt: NOW - 1000 * 60 * 45,
    updatedAt: NOW - 1000 * 60 * 45,
    pages: [
      {
        id: 'page-inv-1',
        originalUrl: '/src/assets/images/sample_invoice_desk_1796496396693.jpg',
        croppedUrl: '/src/assets/images/sample_invoice_desk_1796496396693.jpg',
        processedUrl: '/src/assets/images/sample_invoice_desk_1796496396693.jpg',
        corners: [
          { x: 0.23, y: 0.25 },
          { x: 0.77, y: 0.26 },
          { x: 0.90, y: 0.79 },
          { x: 0.18, y: 0.81 },
        ],
        rotation: 0,
        filter: 'original',
        brightness: 0,
        contrast: 0,
        signatures: [],
        watermark: { ...DEFAULT_WATERMARK },
        width: 900,
        height: 1200,
      },
    ],
  },
  {
    id: 'doc-sample-contract',
    title: 'Service Agreement Draft',
    category: 'Contracts',
    createdAt: NOW - 1000 * 60 * 60 * 5,
    updatedAt: NOW - 1000 * 60 * 60 * 5,
    pages: [
      {
        id: 'page-con-1',
        originalUrl: '/src/assets/images/sample_contract_paper_1796496395835.jpg',
        croppedUrl: '/src/assets/images/sample_contract_paper_1796496395835.jpg',
        processedUrl: '/src/assets/images/sample_contract_paper_1796496395835.jpg',
        corners: [
          { x: 0.13, y: 0.31 },
          { x: 0.66, y: 0.24 },
          { x: 0.95, y: 0.73 },
          { x: 0.32, y: 0.85 },
        ],
        rotation: 0,
        filter: 'original',
        brightness: 0,
        contrast: 0,
        signatures: [],
        watermark: { ...DEFAULT_WATERMARK },
        width: 900,
        height: 1200,
      },
    ],
  },
  {
    id: 'doc-sample-id',
    title: 'Corporate Visitor Pass 0492',
    category: 'ID Cards',
    createdAt: NOW - 1000 * 60 * 60 * 26,
    updatedAt: NOW - 1000 * 60 * 60 * 26,
    isIdCard: true,
    pages: [
      {
        id: 'page-id-1',
        originalUrl: '/src/assets/images/sample_id_card_1796496396706.jpg',
        croppedUrl: '/src/assets/images/sample_id_card_1796496396706.jpg',
        processedUrl: '/src/assets/images/sample_id_card_1796496396706.jpg',
        corners: [
          { x: 0.24, y: 0.26 },
          { x: 0.79, y: 0.26 },
          { x: 0.79, y: 0.74 },
          { x: 0.24, y: 0.74 },
        ],
        rotation: 0,
        filter: 'original',
        brightness: 0,
        contrast: 0,
        signatures: [],
        watermark: { ...DEFAULT_WATERMARK },
        width: 1200,
        height: 900,
      },
    ],
  },
];
