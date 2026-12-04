import type { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', loadComponent: () => import('@features/home/home-page').then((m) => m.HomePage), title: 'MACs' },
  { path: 'settings', loadComponent: () => import('@features/settings/settings-page').then((m) => m.SettingsPage), title: 'Settings' },
  { path: 'notifications', loadComponent: () => import('@features/notices/notices-page').then((m) => m.NoticesPage), title: 'Notifications' },
  {
    path: 'mac/:macId',
    loadComponent: () => import('@features/mac/mac-layout').then((m) => m.MacLayout),
    children: [
      { path: '', loadComponent: () => import('@features/mac/mac-page').then((m) => m.MacPage) },
      { path: 'data-check', loadComponent: () => import('@features/data-check/data-check-page').then((m) => m.DataCheckPage), title: 'Data Check' },
      { path: 'assistant', loadComponent: () => import('@features/assistant/assistant-page').then((m) => m.AssistantPage), title: 'AI chat' },
      { path: 'zone-map', loadComponent: () => import('@features/zone-map/zone-map-page').then((m) => m.ZoneMapPage), title: 'Zone Map', canDeactivate: [(page: { canLeave(): Promise<boolean> | boolean }) => page.canLeave()] },
      { path: 'weather', loadComponent: () => import('@features/weather/weather-page').then((m) => m.WeatherPage), title: 'Weather' },
      { path: 'table/:sheetId', loadComponent: () => import('@features/tables/sheet-page').then((m) => m.SheetPage) },
      { path: 'table/:sheetId/visualization', loadComponent: () => import('@features/dashboard/harvest-visualization-page').then((m) => m.HarvestVisualizationPage), title: 'More visualization' },
      { path: 'table/:sheetId/export', loadComponent: () => import('@features/export/sheet-export-page').then((m) => m.SheetExportPage), title: 'Report as PDF' },
      { path: 'settings', loadComponent: () => import('@features/settings/settings-page').then((m) => m.SettingsPage), title: 'Settings' },
      { path: 'notifications', loadComponent: () => import('@features/notices/notices-page').then((m) => m.NoticesPage), title: 'Notifications' },
      { path: 'google', loadComponent: () => import('@features/google/google-connect-page').then((m) => m.GoogleConnectPage), title: 'Connect a Google Sheet' },
    ],
  },
  { path: '**', redirectTo: '' },
];
