import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider } from '@/contexts/AuthContext';
import { CompanyProvider } from '@/contexts/CompanyContext';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { NotificationProvider } from '@/contexts/NotificationContext';
import { IntegrationsProvider } from '@/contexts/IntegrationsContext';
import { WebSocketProvider } from '@/contexts/WebSocketContext';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <ThemeProvider>
        <AuthProvider>
          <CompanyProvider>
            {/*
              WebSocketProvider: inside AuthProvider so the WS connection
              only opens when the user is authenticated. Wraps
              IntegrationsProvider so integrations can refetch on
              integration.connected WS events.
            */}
            <WebSocketProvider>
              <IntegrationsProvider>
                <NotificationProvider>
                  <App />
                </NotificationProvider>
              </IntegrationsProvider>
            </WebSocketProvider>
          </CompanyProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
