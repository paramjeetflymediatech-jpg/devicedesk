import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Modal,
  StatusBar,
  Dimensions,
  Image,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getApiUrl, setApiUrl, initApiUrl, getOrCreateDeviceId } from '../utils/api';
import { findEmployeeByCredentials, isAdminCredentials, syncWithServer } from '../store/store';
import { sweetAlert } from '../utils/sweetAlert';
import AppIcon from '../components/AppIcon';

const { width } = Dimensions.get('window');

export default function LoginScreen({ onLoginSuccess, onNavigateToForgot }) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [apiUrl, setApiUrlState] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [showLegalModal, setShowLegalModal] = useState(false);
  const [testing, setTesting] = useState(false);

  const [showPassword, setShowPassword] = useState(false);

  // OTP States
  const [requiresOtp, setRequiresOtp] = useState(false);
  const [otpUserId, setOtpUserId] = useState(null);
  const [otpEmail, setOtpEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [resendTimer, setResendTimer] = useState(0);

  // Timer effect for OTP resend
  useEffect(() => {
    let interval = null;
    if (resendTimer > 0) {
      interval = setInterval(() => {
        setResendTimer(prev => prev - 1);
      }, 1000);
    } else if (interval) {
      clearInterval(interval);
    }
    return () => clearInterval(interval);
  }, [resendTimer]);

  useEffect(() => {
    initApiUrl().then(url => {
      setApiUrlState(url);
    });
  }, []);

  const handleSaveConfig = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    if (!apiUrl.trim()) {
      setErrorMsg('API Server URL cannot be empty.');
      return;
    }
    const success = await setApiUrl(apiUrl);
    if (success) {
      sweetAlert({ title: 'Success', text: 'API Server URL updated successfully!', type: 'success' });
      setShowConfig(false);
      setLoading(true);
      const syncResult = await syncWithServer();
      setLoading(false);
      if (!syncResult.success) {
        sweetAlert({ title: 'Warning', text: 'Successfully set URL, but failed to connect to server.', type: 'warning' });
      }
    } else {
      sweetAlert({ title: 'Error', text: 'Failed to save API URL.', type: 'error' });
    }
  };

  const handleTestConnection = async () => {
    if (!apiUrl.trim()) {
      sweetAlert({ title: 'Error', text: 'API Base URL cannot be empty.', type: 'error' });
      return;
    }
    setTesting(true);
    try {
      let cleanUrl = apiUrl.trim();
      if (cleanUrl.endsWith('/')) {
        cleanUrl = cleanUrl.slice(0, -1);
      }
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${cleanUrl}/api/db`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal
      });
      clearTimeout(id);
      if (res.ok) {
        sweetAlert({ title: 'Success', text: 'Server is active and reachable!', type: 'success' });
      } else {
        sweetAlert({ title: 'Connection Failed', text: `Server returned status code ${res.status}`, type: 'error' });
      }
    } catch (err) {
      sweetAlert({ title: 'Connection Error', text: 'Failed to reach server: ' + err.message, type: 'error' });
    } finally {
      setTesting(false);
    }
  };

  const requestOtp = async (uid, uemail) => {
    const baseUrl = getApiUrl();
    try {
      await fetch(`${baseUrl}/api/login/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: uid, email: uemail })
      });
      setResendTimer(60);
    } catch (err) {
      console.log('Failed to request OTP:', err);
    }
  };

  const handleVerifyOtp = async () => {
    if (!otp.trim()) {
      sweetAlert({ title: 'Error', text: 'Please enter the OTP.', type: 'error' });
      return;
    }
    setLoading(true);
    const baseUrl = getApiUrl();
    try {
      const res = await fetch(`${baseUrl}/api/login/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: otpUserId, otp })
      });
      const data = await res.json();

      if (data.success) {
        syncWithServer().catch(() => { });
        setLoading(false);
        sweetAlert({
          title: 'Success',
          text: `Welcome back, ${data.user.name}!`,
          type: 'success',
          onConfirm: () => {
            onLoginSuccess(data.user);
          }
        });
      } else {
        setLoading(false);
        sweetAlert({ title: 'Error', text: data.message || 'Invalid or expired OTP.', type: 'error' });
      }
    } catch (err) {
      setLoading(false);
      sweetAlert({ title: 'Connection Error', text: 'Failed to reach server: ' + err.message, type: 'error' });
    }
  };

  const handleLogin = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    if (!identifier.trim() || !password.trim()) {
      sweetAlert({ title: 'Error', text: 'Please fill in all fields.', type: 'error' });
      return;
    }

    setLoading(true);
    const cleanUsername = identifier.trim();
    const baseUrl = getApiUrl();

    if (isAdminCredentials(cleanUsername, password)) {
      setLoading(false);
      const adminUser = {
        id: 'admin',
        name: 'Administrator',
        email: 'admin@devicedesk.com',
        role: 'admin',
        dbRole: 'admin',
      };
      sweetAlert({
        title: 'Success',
        text: 'Welcome back, Administrator!',
        type: 'success',
        onConfirm: () => {
          onLoginSuccess(adminUser);
        }
      });
      return;
    }

    try {
      const deviceId = await getOrCreateDeviceId();
      const deviceModel = Platform.OS === 'android' ? 'Android Device' : 'iOS Device';

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);

      const response = await fetch(`${baseUrl}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          identifier: cleanUsername, 
          password,
          deviceId,
          deviceModel
        }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      const data = await response.json();

      if (response.ok && data.success) {
        if (data.requiresOtp) {
          setRequiresOtp(true);
          setOtpUserId(data.userId);
          setOtpEmail(data.email);
          setLoading(false);
          requestOtp(data.userId, data.email);
          return;
        }

        syncWithServer().catch(() => { });
        setLoading(false);

        sweetAlert({
          title: 'Success',
          text: `Welcome back, ${data.user.name}!`,
          type: 'success',
          onConfirm: () => {
            onLoginSuccess(data.user);
          }
        });
        return;
      } else {
        setLoading(false);
        let alertTitle = 'Error';
        if (data.activeRouteBlocked) {
          alertTitle = 'Active Route in Progress 🚫';
        } else if (response.status === 403) {
          alertTitle = 'Access Restricted';
        }

        sweetAlert({
          title: alertTitle,
          text: data.message || 'Invalid credentials.',
          type: 'error'
        });
        return;
      }
    } catch (err) {
      console.log('Server login failed or timed out, trying offline fallback:', err.message);
    }

    if (isAdminCredentials(cleanUsername, password)) {
      setLoading(false);
      const adminUser = {
        id: 'admin',
        name: 'Administrator',
        email: 'admin@devicedesk.com',
        role: 'admin',
      };
      sweetAlert({
        title: 'Success',
        text: 'Logged in successfully as Administrator (Offline).',
        type: 'success',
        onConfirm: () => {
          onLoginSuccess(adminUser);
        }
      });
      return;
    }

    const employee = findEmployeeByCredentials(cleanUsername, password);
    setLoading(false);

    if (employee) {
      const empStatus = (employee.status || 'Active').toLowerCase().trim();
      if (empStatus === 'inactive') {
        sweetAlert({
          title: 'Account Inactive',
          text: ' Your account is currently inactive. Please contact Administrator or HR to reactivate your account.',
          type: 'error'
        });
        return;
      }
      if (empStatus === 'paused') {
        sweetAlert({
          title: 'Account Paused',
          text: ' Your account has been paused due to suspicious activities. Please contact Admin/IT Support.',
          type: 'error'
        });
        return;
      }
      const isEmployeeAdmin =
        employee.role === 'Admin' ||
        employee.role === 'Management' ||
        employee.role === 'IT Engineer';

      const empUser = {
        id: employee.id,
        name: employee.name,
        email: employee.email,
        role: isEmployeeAdmin ? 'admin' : 'employee',
        dbRole: employee.role,
        department: employee.department,
        ticketLimit: employee.ticketLimit,
        status: employee.status || 'Active',
      };

      sweetAlert({
        title: 'Success',
        text: `Welcome back, ${employee.name}! (Offline)`,
        type: 'success',
        onConfirm: () => {
          onLoginSuccess(empUser);
        }
      });
    } else {
      sweetAlert({ title: 'Error', text: 'Invalid username/email or password.', type: 'error' });
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="dark-content" />

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>

          {/* Top Bar with Server Settings Gear */}
          {/* <View style={styles.topBarRow}>
            <View style={styles.subTagPill}>
              <Text style={styles.subTagPillText}>✨ ENTERPRISE PORTAL</Text>
            </View>
            <TouchableOpacity 
              style={styles.gearButton} 
              onPress={() => setShowConfig(true)}
              activeOpacity={0.75}
            >
              <Text style={styles.gearIcon}>⚙️ Server API</Text>
            </TouchableOpacity>
          </View> */}

          {/* Header & Logo */}
          <View style={styles.headerContainer}>
            <Image
              source={require('../assets/flymedia_logo.png')}
              style={styles.logoImage}
              resizeMode="contain"
            />
            <Text style={styles.subtitle}>System Tracking & Support Portal</Text>
          </View>

          {/* Clean White Card */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>{requiresOtp ? 'OTP Verification' : 'Sign In to Account'}</Text>

            {errorMsg ? (
              <View style={styles.errorAlert}>
                <Text style={styles.errorAlertText}>⚠️ {errorMsg}</Text>
              </View>
            ) : null}

            {successMsg ? (
              <View style={styles.successAlert}>
                <Text style={styles.successAlertText}>✓ {successMsg}</Text>
              </View>
            ) : null}

            {requiresOtp ? (
              <View>
                <Text style={styles.label}>OTP Verification Code</Text>
                <View style={styles.inputWrapper}>
                  <TextInput
                    style={styles.input}
                    placeholder="Enter 6-digit OTP"
                    placeholderTextColor="#94a3b8"
                    value={otp}
                    onChangeText={setOtp}
                    keyboardType="number-pad"
                    maxLength={6}
                    editable={!loading}
                  />
                </View>

                <TouchableOpacity 
                  style={[styles.loginButton, loading && { opacity: 0.7 }]} 
                  onPress={handleVerifyOtp}
                  disabled={loading}
                >
                  {loading ? (
                    <ActivityIndicator color="#ffffff" size="small" />
                  ) : (
                    <Text style={styles.loginButtonText}>Verify OTP</Text>
                  )}
                </TouchableOpacity>

                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 16 }}>
                  <TouchableOpacity 
                    onPress={() => {
                      if (resendTimer === 0) {
                        requestOtp(otpUserId, otpEmail);
                      }
                    }}
                    disabled={resendTimer > 0}
                  >
                    <Text style={{ color: resendTimer > 0 ? '#94a3b8' : '#06b6d4', fontSize: 14 }}>
                      {resendTimer > 0 ? `Resend OTP in ${resendTimer}s` : 'Resend OTP'}
                    </Text>
                  </TouchableOpacity>
                  
                  <TouchableOpacity onPress={() => setRequiresOtp(false)}>
                    <Text style={{ color: '#64748b', fontSize: 14 }}>Back to Login</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View>
                {/* Email Field */}
                <Text style={styles.label}>Username or Email</Text>
                <View style={styles.inputWrapper}>
                  <TextInput
                    style={styles.input}
                    placeholder="Please enter your company email"
                    placeholderTextColor="#94a3b8"
                    value={identifier}
                    onChangeText={setIdentifier}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>

                {/* Password Field */}
                <View style={styles.labelRow}>
                  <Text style={styles.label}>Password</Text>
                  <TouchableOpacity onPress={onNavigateToForgot} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                    <Text style={styles.forgotBtnText}>Forgot Password?</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.inputWrapper}>
                  <TextInput
                    style={[styles.input, { paddingRight: 45 }]}
                    placeholder="••••••••"
                    placeholderTextColor="#94a3b8"
                    secureTextEntry={!showPassword}
                    value={password}
                    onChangeText={setPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <TouchableOpacity
                    style={styles.eyeBtn}
                    onPress={() => setShowPassword(!showPassword)}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  >
                    <AppIcon name={showPassword ? 'eye-off' : 'eye'} size={20} color="#64748b" />
                  </TouchableOpacity>
                </View>

                {/* Solid Black Login Button */}
                <TouchableOpacity style={styles.loginButton} onPress={handleLogin} disabled={loading} activeOpacity={0.88}>
                  {loading ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text style={styles.loginButtonText}>Sign In →</Text>
                  )}
                </TouchableOpacity>

                {/* Quick Test Logins */}
                {/* <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
                  <TouchableOpacity
                    style={{ flex: 1, backgroundColor: '#eff6ff', paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#bfdbfe', alignItems: 'center' }}
                    onPress={() => {
                      setIdentifier('admin');
                      setPassword('admin123');
                      const adminUser = {
                        id: 'admin',
                        name: 'Administrator',
                        email: 'admin@devicedesk.com',
                        role: 'admin',
                        dbRole: 'admin',
                      };
                      onLoginSuccess(adminUser);
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#2563eb' }}>⚡ Admin</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={{ flex: 1, backgroundColor: '#f5f3ff', paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#ddd6fe', alignItems: 'center' }}
                    onPress={() => {
                      const tlUser = {
                        id: 'emp_tl',
                        name: 'Team Leader',
                        email: 'leader@devicedesk.com',
                        role: 'Team Leader',
                        dbRole: 'Team Leader',
                        department: 'Development',
                      };
                      onLoginSuccess(tlUser);
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#7c3aed' }}>👔 Team Lead</Text>
                  </TouchableOpacity>
                </View> */}
              </View>
            )}
          </View>



          {/* Footer */}
          <View style={styles.footerContainer}>
            <Text style={styles.footerText}>Secured by DeviceDesk  </Text>
            <TouchableOpacity style={{ marginTop: 6 }} onPress={() => setShowLegalModal(true)}>
              <Text style={styles.footerLinkText}>Privacy Policy & Terms of Service</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Legal Modal */}
      <Modal
        visible={showLegalModal}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setShowLegalModal(false)}
      >
        <SafeAreaView style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Device Desk Privacy Policy</Text>
            <ScrollView style={styles.modalScroll}>
              <Text style={styles.legalHeader}>1. App & Developer Identification</Text>
              <Text style={styles.legalText}>
                {"Device Desk (DeviceDesk) is an enterprise hardware tracking, IT complaint management, and workplace attendance solution developed and operated by Fly Media Technology."}
              </Text>

              <Text style={styles.legalHeader}>2. Data Collection & Permissions</Text>
              <Text style={styles.legalText}>
                {"• Personal Data: Full name, email address, employee ID, and job role.\n• Location Data: GPS coordinates accessed during attendance punch-in/out for geofence validation and for active field marketing shifts only.\n• Camera & Media: Used to photograph equipment damage for IT tickets, task completion, and internal team chat.\n• Audio/Microphone: Used exclusively for optional voice messages in internal chat.\n• Device Info & Push Tokens: Device model, OS version, and Firebase FCM tokens for shift alerts and ticket notifications."}
              </Text>

              <Text style={styles.legalHeader}>3. Security & Third-Party Disclosure</Text>
              <Text style={styles.legalText}>
                All data is encrypted in transit (TLS 1.3/HTTPS) and at rest (AES-256). We strictly do not sell, rent, or lease any user or corporate data to third-party advertisers or data brokers.
              </Text>

              <Text style={styles.legalHeader}>4. Account & Data Deletion Rights</Text>
              <Text style={styles.legalText}>
                Users have the right to request permanent account and data deletion at any time in-app or via our public web portal:
              </Text>
              <TouchableOpacity
                style={{ marginVertical: 8, padding: 10, backgroundColor: '#fee2e2', borderRadius: 8, borderWidth: 1, borderColor: '#fca5a5' }}
                onPress={() => Linking.openURL('https://devicedesk.flymediatech.com/account-deletion')}
              >
                <Text style={{ color: '#dc2626', fontWeight: '700', fontSize: 13, textAlign: 'center' }}>
                  🗑️ Request Web Account Deletion
                </Text>
              </TouchableOpacity>

              <Text style={styles.legalHeader}>5. View Full Privacy Policy Online</Text>
              <TouchableOpacity
                style={{ marginVertical: 8, padding: 10, backgroundColor: '#e0f2fe', borderRadius: 8, borderWidth: 1, borderColor: '#7dd3fc' }}
                onPress={() => Linking.openURL('https://devicedesk.flymediatech.com/privacy-policy')}
              >
                <Text style={{ color: '#0284c7', fontWeight: '700', fontSize: 13, textAlign: 'center' }}>
                  🌐 Open Official Privacy Policy Webpage
                </Text>
              </TouchableOpacity>

              <Text style={styles.legalHeader}>6. Support & Contact</Text>
              <Text style={styles.legalText}>
                Developer: Fly Media Technology{"\n"}Email: support@flymediatech.com
              </Text>
            </ScrollView>
            <TouchableOpacity style={styles.closeBtn} onPress={() => setShowLegalModal(false)}>
              <Text style={styles.closeBtnText}>Close</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 22,
    paddingVertical: 25,
  },
  topBarRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
  },
  subTagPill: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 20,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  subTagPillText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: 1,
  },
  gearButton: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 20,
    paddingVertical: 5,
    paddingHorizontal: 12,
  },
  gearIcon: {
    color: '#0f172a',
    fontSize: 11.5,
    fontWeight: '700',
  },
  headerContainer: {
    alignItems: 'center',
    marginBottom: 26,
  },
  logoImage: {
    width: 230,
    height: 75,
    marginBottom: 8,
    alignSelf: 'center',
  },
  subtitle: {
    fontSize: 13.5,
    color: '#475569',
    fontWeight: '500',
    textAlign: 'center',
  },
  card: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 24,
    padding: 24,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 5,
    marginBottom: 20,
  },
  cardTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#0f172a',
    marginBottom: 20,
    letterSpacing: -0.3,
  },
  labelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 8,
  },
  forgotBtnText: {
    color: '#0284c7',
    fontSize: 12.5,
    fontWeight: '700',
  },
  inputWrapper: {
    position: 'relative',
    justifyContent: 'center',
    marginBottom: 18,
  },
  input: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 13,
    fontSize: 14.5,
    color: '#0f172a',
  },
  eyeBtn: {
    position: 'absolute',
    right: 14,
    padding: 4,
  },
  eyeIcon: {
    fontSize: 16,
  },
  loginButton: {
    backgroundColor: '#0f172a',
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 6,
  },
  loginButtonText: {
    fontSize: 16,
    fontWeight: '800',
    color: '#ffffff',
    letterSpacing: 0.5,
  },
  errorAlert: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 12,
    padding: 12,
    marginBottom: 18,
  },
  errorAlertText: {
    color: '#dc2626',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  successAlert: {
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#86efac',
    borderRadius: 12,
    padding: 12,
    marginBottom: 18,
  },
  successAlertText: {
    color: '#16a34a',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 18,
  },
  footerContainer: {
    alignItems: 'center',
    marginTop: 10,
  },
  footerText: {
    color: '#64748b',
    fontSize: 12,
    fontWeight: '500',
  },
  footerLinkText: {
    color: '#0f172a',
    fontSize: 12,
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContent: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 22,
    padding: 24,
    width: '100%',
    maxHeight: '85%',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 10,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
    marginBottom: 12,
    textAlign: 'center',
  },
  configDesc: {
    color: '#475569',
    fontSize: 13,
    marginBottom: 18,
    lineHeight: 18,
    textAlign: 'center',
  },
  testBtn: {
    borderWidth: 1,
    borderColor: '#0f172a',
    backgroundColor: '#f1f5f9',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    marginBottom: 16,
  },
  testBtnText: {
    color: '#0f172a',
    fontWeight: '700',
    fontSize: 13.5,
  },
  modalButtonsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 12,
    marginTop: 10,
  },
  cancelBtn: {
    paddingVertical: 11,
    paddingHorizontal: 18,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f1f5f9',
  },
  cancelBtnText: {
    color: '#475569',
    fontWeight: '600',
  },
  saveBtn: {
    paddingVertical: 11,
    paddingHorizontal: 20,
    borderRadius: 12,
    backgroundColor: '#0f172a',
  },
  saveBtnText: {
    color: '#ffffff',
    fontWeight: '800',
  },
  modalScroll: {
    marginBottom: 16,
  },
  legalHeader: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
    marginTop: 12,
    marginBottom: 6,
  },
  legalText: {
    fontSize: 12.5,
    color: '#334155',
    lineHeight: 19,
  },
  closeBtn: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  closeBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
  },
});
