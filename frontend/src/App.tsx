// =============================================================================
// src/App.tsx
// =============================================================================

import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { ToastContainer } from 'react-toastify';

import 'bootstrap/dist/css/bootstrap.min.css';
import 'react-toastify/dist/ReactToastify.css';

// =============================================================================
// PAGE IMPORTS
// =============================================================================

import LandingPage from './pages/LandingPage';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const CommissionManagementPage = lazy(() => import('./pages/CommissionManagementPage'));
const FinancialDashboardPage = lazy(() => import('./pages/FinancialDashboardPage'));
const TransactionsPage = lazy(() => import('./pages/TransactionsPage'));

import AdminNotificationCenter from './components/AdminNotificationCenter';
import Navbar from './components/Navbar';
import './pages/PayVerifyOnboarding.css';

import ProtectedRoute from './components/ProtectedRoute';

const QRCodeGeneratorPage = lazy(() => import('./pages/QRCodeGeneratorPage'));
const QRVerificationPage = lazy(() => import('./pages/QrVerificationPages'));
const MerchantTeamPage = lazy(() => import('./pages/MerchantTeamPage'));
const StaffInvitePage = lazy(() => import('./pages/StaffInvitePage'));
const InventoryPage = lazy(() => import('./pages/InventoryPage'));
const ExpiredSessionPage = lazy(() => import('./pages/ExpiredSessionPage'));
const QRPreviewPage = lazy(() => import('./pages/QRPreviewPage'));

const AdminTransactionsPage = lazy(() => import('./pages/adminTransactionPage'));

const BankLoginPage = lazy(() => import('./pages/BankLoginPage'));
const UserRegistration = lazy(() => import('./pages/UserRegistration'));
const BankRegistrationForm = lazy(() => import('./pages/BankRegistrationForm'));

const MerchantCreatedPage = lazy(() => import('./pages/MerchantCreatedPage'));
const UserProfile = lazy(() => import('./pages/UserProfile'));

const OwnershipReviewPage = lazy(() => import('./pages/OwnershipReviewPage'));
const TransactionDetailsPage = lazy(() => import('./pages/TransactionDetailsPage'));

const BankDashboard = lazy(() => import('./pages/BankDashboard'));
import BankProtectedRoute from './components/BankProtectedRoute';

const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));

const MerchantVerificationPage = lazy(() => import('./pages/MerchantVerificationPage'));
const InvoicePayPage = lazy(() => import('./pages/InvoicePayPage'));

const PurchaseOrderDetailsPage = lazy(() => import('./pages/PurchaseOrderDetailsPage'));

const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage'));
const ApplicationDirectory = lazy(() => import('./pages/AdminApplicationsPage').then(m => ({default:m.ApplicationDirectory})));
const ApplicationDetails = lazy(() => import('./pages/AdminApplicationsPage').then(m => ({default:m.ApplicationDetails})));
const ApplicationReviewPage = lazy(() => import('./pages/ApplicationReviewPage'));
const MerchantOnboardingPage = lazy(() => import('./pages/MerchantOnboardingPage'));
const MerchantAccountStatusPage = lazy(() => import('./pages/MerchantAccountStatusPage'));
const AdminMerchantDetailsPage = lazy(() => import('./pages/AdminMerchantDetailsPage'));

// =============================================================================
// APP
// =============================================================================

const App = () => {
    return (
        <>
            <ToastContainer
                position="top-center"
                autoClose={3000}
            />

            <Suspense fallback={
                <div
                    role="status"
                    aria-live="polite"
                    style={{
                        minHeight: '50vh',
                        display: 'grid',
                        placeItems: 'center'
                    }}
                >
                    Loading PayVerify...
                </div>
            }>
            <Routes>

                {/* =============================================================
                   LANDING PAGE
                ============================================================= */}
                <Route
                    path="/"
                    element={<LandingPage />}
                />


                {/* =============================================================
                   PUBLIC INVOICE / PAYMENT ROUTES

                   WHY:
                   These routes must remain public because customers opening
                   an invoice payment link may not have a PayVerify account.
                ============================================================= */}

                <Route
                    path="/pay/:invoiceId"
                    element={<InvoicePayPage />}
                />

                <Route
                    path="/pay/:invoiceId/verify"
                    element={<MerchantVerificationPage />}
                />
                <Route
                    path="/invoice-pay/:invoiceId"
                    element={<InvoicePayPage />}
                />


                {/* =============================================================
                   PUBLIC ROUTES
                ============================================================= */}
                <Route path="/verify-email" element={<VerifyEmailPage />} />

                <Route
                    path="/login"
                    element={<LoginPage />}
                />

                <Route
                    path="/register"
                    element={<RegisterPage />}
                />

                <Route
                    path="/register-user"
                    element={<UserRegistration />}
                />

                <Route
                    path="/register-bank"
                    element={<BankRegistrationForm />}
                />

                <Route
                    path="/bank-login"
                    element={<BankLoginPage />}
                />

                <Route
                    path="/verify/:token"
                    element={<QRVerificationPage />}
                />

                <Route
                    path="/qr-verify"
                    element={<QRPreviewPage />}
                />

                <Route
                    path="/expired"
                    element={<ExpiredSessionPage />}
                />

                <Route
                    path="/admin-transactions"
                    element={<AdminTransactionsPage />}
                />

                <Route
                    path="/transactions/:reference"
                    element={<TransactionDetailsPage />}
                />

                <Route
                    path="/forgot-password"
                    element={<ForgotPasswordPage />}
                />

                <Route
                    path="/reset-password"
                    element={<ResetPasswordPage />}
                />

                <Route
                    path="/merchant-created/:merchantId"
                    element={<MerchantCreatedPage />}
                />

                {/* =============================================================
                   PROTECTED ROUTES
                ============================================================= */}

                <Route path="/onboarding/review" element={<ProtectedRoute><ApplicationReviewPage /></ProtectedRoute>} />
                <Route path="/onboarding/:step?" element={<ProtectedRoute><MerchantOnboardingPage /></ProtectedRoute>} />
                <Route path="/account-status" element={<ProtectedRoute><MerchantAccountStatusPage /></ProtectedRoute>} />
                <Route path="/admin/commission" element={<ProtectedRoute><Navbar /><CommissionManagementPage /></ProtectedRoute>} />

                <Route path="/admin/applications" element={<ProtectedRoute><Navbar /><ApplicationDirectory /></ProtectedRoute>} />
                <Route path="/admin/applications/:id" element={<ProtectedRoute><Navbar /><ApplicationDetails /></ProtectedRoute>} />
                <Route path="/admin/merchants/:id" element={<ProtectedRoute><Navbar /><AdminMerchantDetailsPage /></ProtectedRoute>} />
                <Route path="/admin/notifications" element={<ProtectedRoute><Navbar /><AdminNotificationCenter full /></ProtectedRoute>} />
                <Route path="/admin/ownership" element={<ProtectedRoute><Navbar /><OwnershipReviewPage /></ProtectedRoute>} />
                <Route path="/staff/accept" element={<StaffInvitePage />} />
                <Route path="/staff" element={<ProtectedRoute><MerchantTeamPage /></ProtectedRoute>} />
                <Route path="/admin/merchants/:merchantId/staff" element={<ProtectedRoute><MerchantTeamPage /></ProtectedRoute>} />
                <Route path="/inventory" element={<ProtectedRoute><InventoryPage /></ProtectedRoute>} />
                <Route path="/financials" element={<ProtectedRoute><Navbar adminOnly /><FinancialDashboardPage /></ProtectedRoute>} />

                <Route
                    path="/dashboard"
                    element={
                        <ProtectedRoute>
                            <DashboardPage />
                        </ProtectedRoute>
                    }
                />

                <Route
                    path="/transactions"
                    element={
                        <ProtectedRoute>
                            <TransactionsPage />
                        </ProtectedRoute>
                    }
                />


                {/* =============================================================
                   PURCHASE ORDER DETAILS

                   Existing route:
                   /purchase-orders/149

                   Used when a user clicks a PO from the dashboard.
                ============================================================= */}

                <Route
                    path="/purchase-orders/:id"
                    element={
                        <ProtectedRoute>
                            <Navbar adminOnly /><PurchaseOrderDetailsPage />
                        </ProtectedRoute>
                    }
                />


                {/* =============================================================
                   NEW: CONTINUE PURCHASE ORDER ROUTE

                   WHY:
                   PurchaseOrderDetailsPage now contains:

                       Continue Order →

                   for POs whose status is still PENDING.

                   The button navigates to:

                       /purchase-orders/:id/edit

                   Without this route, React Router would fall through to the
                   wildcard "*" route and redirect the user back to "/".

                   CURRENT IMPLEMENTATION:
                   We point this route to PurchaseOrderDetailsPage so the route
                   exists and does not redirect to the landing page.

                   NEXT STEP:
                   Once the actual Purchase Order creation/edit form component
                   is identified, replace PurchaseOrderDetailsPage below with
                   that component.

                   Example:

                       <PurchaseOrderFormPage />

                   The form page should then use the :id parameter to load the
                   existing PO and allow the user to continue the workflow.
                ============================================================= */}

                <Route
                    path="/purchase-orders/:id/edit"
                    element={
                        <ProtectedRoute>
                            <Navbar adminOnly /><PurchaseOrderDetailsPage />
                        </ProtectedRoute>
                    }
                />


                {/* =============================================================
                   QR GENERATOR
                ============================================================= */}

                <Route
                    path="/qr-generator"
                    element={
                        <ProtectedRoute>
                            <QRCodeGeneratorPage />
                        </ProtectedRoute>
                    }
                />


                {/* =============================================================
                   USER PROFILE
                ============================================================= */}

                <Route
                    path="/profile"
                    element={
                        <ProtectedRoute>
                            <Navbar adminOnly /><UserProfile />
                        </ProtectedRoute>
                    }
                />


                {/* =============================================================
                   BANK PROTECTED ROUTES
                ============================================================= */}

                <Route
                    path="/bank-dashboard"
                    element={
                        <BankProtectedRoute>
                            <BankDashboard />
                        </BankProtectedRoute>
                    }
                />


                {/* =============================================================
                   FALLBACK ROUTE

                   Any route that does not exist redirects to the landing page.

                   IMPORTANT:
                   All valid public and protected routes must be declared above
                   this wildcard route.
                ============================================================= */}

                <Route
                    path="*"
                    element={
                        <Navigate
                            to="/"
                            replace
                        />
                    }
                />

            </Routes>
            </Suspense>
        </>
    );
};

export default App;
