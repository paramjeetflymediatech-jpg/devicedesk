import React, { useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Switch,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { useTheme } from '../../utils/ThemeContext';
import { fetchGrievancesApi, submitGrievanceApi } from '../../utils/api';
import { getEmployees } from '../../store/store';
import { sweetAlert } from '../../utils/sweetAlert';
import { formatIstDateTime } from '../../utils/dateUtils';

const CATEGORIES = [
  { value: 'NOISE_DISTURBANCE', label: 'Noise / Loud Speaking / Disruption' },
  { value: 'INTERPERSONAL_CONFLICT', label: 'Interpersonal Conflict / Friction' },
  { value: 'WORKPLACE_CONDUCT', label: 'Unprofessional Conduct / Etiquette' },
  { value: 'COMMUNICATION', label: 'Communication Breakdown' },
  { value: 'WORK_ALLOCATION', label: 'Work Allocation / Deadlines' },
  { value: 'FACILITIES_DESK', label: 'Workstation / Seating Concern' },
  { value: 'OTHER', label: 'Other Workplace Grievance' },
];

const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

const STATUS_STYLE = {
  SUBMITTED: { bg: '#dbeafe', text: '#1d4ed8', label: 'Submitted' },
  UNDER_REVIEW: { bg: '#fef3c7', text: '#b45309', label: 'Under Review' },
  ACTION_TAKEN: { bg: '#ede9fe', text: '#6d28d9', label: 'Action Taken' },
  RESOLVED: { bg: '#dcfce7', text: '#15803d', label: 'Resolved' },
  DISMISSED: { bg: '#f1f5f9', text: '#475569', label: 'Dismissed' },
};

export default function EmployeeGrievances({ user, onBack }) {
  const { isDark, themeColors } = useTheme();
  const [subTab, setSubTab] = useState('FORM'); // 'FORM' | 'HISTORY'
  const [employees, setEmployees] = useState(() => getEmployees() || []);

  const [category, setCategory] = useState('NOISE_DISTURBANCE');
  const [severity, setSeverity] = useState('MEDIUM');
  const [targetId, setTargetId] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [grievances, setGrievances] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!user?.id) return;
    setLoadingHistory(true);
    try {
      const res = await fetchGrievancesApi({ employeeId: user.id });
      if (res?.success && Array.isArray(res.grievances)) {
        setGrievances(res.grievances);
      }
    } catch (err) {
      console.warn('Load employee grievances error:', err);
    } finally {
      setLoadingHistory(false);
    }
  }, [user?.id]);

  useEffect(() => {
    setEmployees(getEmployees() || []);
    loadHistory();
  }, [loadHistory]);

  const colleagueOptions = employees.filter((e) => {
    if (!e || String(e.id) === String(user?.id)) return false;
    const r = (e.role || '').toLowerCase();
    const s = (e.status || 'Active').toLowerCase();
    return s === 'active' && r !== 'client' && r !== 'candidate';
  });

  const handleSubmit = async () => {
    if (!subject.trim() || !description.trim()) {
      sweetAlert({ title: 'Required Fields', text: 'Please enter a subject and details of the concern.', type: 'warning' });
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitGrievanceApi({
        reporter_id: user?.id,
        reported_against_id: targetId || null,
        category,
        severity,
        subject: subject.trim(),
        description: description.trim(),
        is_anonymous: isAnonymous ? 1 : 0,
      });

      if (res?.success) {
        setSubject('');
        setDescription('');
        setTargetId('');
        setIsAnonymous(false);
        sweetAlert({
          title: 'Submitted Confidentially',
          text: 'Your workplace grievance has been forwarded directly to HR.',
          type: 'success',
        });
        await loadHistory();
        setSubTab('HISTORY');
      } else {
        sweetAlert({ title: 'Submission Failed', text: res?.error || 'Could not submit grievance.', type: 'error' });
      }
    } catch (err) {
      sweetAlert({ title: 'Network Error', text: err?.message || 'Unable to submit grievance.', type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: themeColors.background }}>
      <View style={[styles.topHeader, { backgroundColor: themeColors.cardBg, borderBottomColor: themeColors.border }]}>
        {onBack && (
          <TouchableOpacity onPress={onBack} style={[styles.backBtn, { borderColor: themeColors.border }]}>
            <Text style={{ fontSize: 13, fontWeight: '700', color: themeColors.textPrimary }}>← Back</Text>
          </TouchableOpacity>
        )}
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 17, fontWeight: '800', color: themeColors.textPrimary }}>🛡️ Workplace Grievance</Text>
          <Text style={{ fontSize: 11, color: themeColors.textSecondary }}>Confidential HR Support Channel</Text>
        </View>
      </View>

      <View style={[styles.segmentWrap, { backgroundColor: themeColors.cardBg, borderColor: themeColors.border }]}>
        <TouchableOpacity
          style={[styles.segmentBtn, subTab === 'FORM' && { backgroundColor: '#e11d48' }]}
          onPress={() => setSubTab('FORM')}
        >
          <Text style={[styles.segmentText, { color: subTab === 'FORM' ? '#ffffff' : themeColors.textSecondary }]}>
            Report Concern
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.segmentBtn, subTab === 'HISTORY' && { backgroundColor: '#e11d48' }]}
          onPress={() => setSubTab('HISTORY')}
        >
          <Text style={[styles.segmentText, { color: subTab === 'HISTORY' ? '#ffffff' : themeColors.textSecondary }]}>
            My Submissions ({grievances.length})
          </Text>
        </TouchableOpacity>
      </View>

      {subTab === 'FORM' ? (
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <View style={[styles.card, { backgroundColor: themeColors.cardBg, borderColor: themeColors.border }]}>
            <Text style={[styles.label, { color: themeColors.textPrimary }]}>Category</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {CATEGORIES.map((c) => {
                  const active = category === c.value;
                  return (
                    <TouchableOpacity
                      key={c.value}
                      onPress={() => setCategory(c.value)}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: active ? '#e11d48' : (isDark ? '#1e293b' : '#f1f5f9'),
                          borderColor: active ? '#e11d48' : themeColors.border,
                        },
                      ]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#ffffff' : themeColors.textPrimary }}>
                        {c.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>

            <Text style={[styles.label, { color: themeColors.textPrimary }]}>Urgency / Severity</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
              {SEVERITIES.map((sev) => {
                const active = severity === sev;
                return (
                  <TouchableOpacity
                    key={sev}
                    onPress={() => setSeverity(sev)}
                    style={[
                      styles.sevBtn,
                      {
                        backgroundColor: active ? '#e11d48' : (isDark ? '#1e293b' : '#f8fafc'),
                        borderColor: active ? '#e11d48' : themeColors.border,
                      },
                    ]}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '800', color: active ? '#ffffff' : themeColors.textPrimary }}>
                      {sev}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.label, { color: themeColors.textPrimary }]}>Related Colleague (Optional)</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity
                  onPress={() => setTargetId('')}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: !targetId ? '#2563eb' : (isDark ? '#1e293b' : '#f1f5f9'),
                      borderColor: !targetId ? '#2563eb' : themeColors.border,
                    },
                  ]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: !targetId ? '#ffffff' : themeColors.textPrimary }}>
                    General / Workplace
                  </Text>
                </TouchableOpacity>
                {colleagueOptions.map((emp) => {
                  const selected = String(targetId) === String(emp.id);
                  return (
                    <TouchableOpacity
                      key={emp.id}
                      onPress={() => setTargetId(emp.id)}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: selected ? '#2563eb' : (isDark ? '#1e293b' : '#f1f5f9'),
                          borderColor: selected ? '#2563eb' : themeColors.border,
                        },
                      ]}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: selected ? '#ffffff' : themeColors.textPrimary }}>
                        {emp.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>

            <Text style={[styles.label, { color: themeColors.textPrimary }]}>Subject *</Text>
            <TextInput
              style={[styles.input, { backgroundColor: isDark ? '#0f172a' : '#f8fafc', color: themeColors.textPrimary, borderColor: themeColors.border }]}
              placeholder="Brief summary of the concern..."
              placeholderTextColor={themeColors.textSecondary}
              value={subject}
              onChangeText={setSubject}
            />

            <Text style={[styles.label, { color: themeColors.textPrimary }]}>Incident Details *</Text>
            <TextInput
              style={[styles.input, styles.textArea, { backgroundColor: isDark ? '#0f172a' : '#f8fafc', color: themeColors.textPrimary, borderColor: themeColors.border }]}
              placeholder="Describe what happened, frequency, and impact..."
              placeholderTextColor={themeColors.textSecondary}
              multiline
              numberOfLines={4}
              value={description}
              onChangeText={setDescription}
            />

            <View style={[styles.anonRow, { borderColor: themeColors.border, backgroundColor: isDark ? '#0f172a' : '#f8fafc' }]}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: themeColors.textPrimary }}>🔒 Submit Anonymously</Text>
                <Text style={{ fontSize: 11, color: themeColors.textSecondary }}>
                  Your name stays hidden from peer visibility while HR tracks resolution.
                </Text>
              </View>
              <Switch value={isAnonymous} onValueChange={setIsAnonymous} />
            </View>

            <TouchableOpacity
              onPress={handleSubmit}
              disabled={submitting}
              style={[styles.submitBtn, { opacity: submitting ? 0.65 : 1 }]}
            >
              {submitting ? (
                <ActivityIndicator color="#ffffff" size="small" />
              ) : (
                <Text style={{ color: '#ffffff', fontWeight: '800', fontSize: 14 }}>Submit Grievance to HR</Text>
              )}
            </TouchableOpacity>
          </View>
        </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={<RefreshControl refreshing={loadingHistory} onRefresh={loadHistory} colors={['#e11d48']} />}
        >
          {loadingHistory && grievances.length === 0 ? (
            <ActivityIndicator size="large" color="#e11d48" style={{ marginTop: 40 }} />
          ) : grievances.length === 0 ? (
            <View style={[styles.card, { backgroundColor: themeColors.cardBg, borderColor: themeColors.border, alignItems: 'center', padding: 28 }]}>
              <Text style={{ fontSize: 14, fontWeight: '700', color: themeColors.textPrimary }}>No Grievances Submitted</Text>
              <Text style={{ fontSize: 12, color: themeColors.textSecondary, marginTop: 4, textAlign: 'center' }}>
                Any workplace concerns you raise will appear here with HR status updates.
              </Text>
            </View>
          ) : (
            grievances.map((g) => {
              const st = STATUS_STYLE[g.status] || STATUS_STYLE.SUBMITTED;
              return (
                <View key={g.id} style={[styles.card, { backgroundColor: themeColors.cardBg, borderColor: themeColors.border }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, backgroundColor: st.bg }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: st.text }}>{st.label}</Text>
                    </View>
                    <Text style={{ fontSize: 11, color: themeColors.textSecondary }}>
                      {g.created_at ? formatIstDateTime(g.created_at) : ''}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 15, fontWeight: '800', color: themeColors.textPrimary }}>{g.subject}</Text>
                  <Text style={{ fontSize: 11.5, color: '#e11d48', fontWeight: '700', marginTop: 2 }}>
                    {g.category} • {g.severity} {g.reported_against_name ? `• Against: ${g.reported_against_name}` : ''}
                  </Text>
                  <Text style={{ fontSize: 12.5, color: themeColors.textSecondary, marginTop: 6, lineHeight: 18 }}>
                    {g.description}
                  </Text>
                  {g.hr_notes ? (
                    <View style={{ marginTop: 10, padding: 10, borderRadius: 8, backgroundColor: isDark ? '#0f172a' : '#f0fdf4', borderWidth: 1, borderColor: '#86efac' }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#15803d' }}>HR Resolution Notes:</Text>
                      <Text style={{ fontSize: 12, color: themeColors.textPrimary, marginTop: 2 }}>{g.hr_notes}</Text>
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  backBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  segmentWrap: {
    flexDirection: 'row',
    margin: 14,
    padding: 4,
    borderRadius: 12,
    borderWidth: 1,
    gap: 6,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    alignItems: 'center',
  },
  segmentText: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  scrollContent: {
    paddingHorizontal: 14,
    paddingBottom: 30,
  },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    marginBottom: 12,
  },
  label: {
    fontSize: 12.5,
    fontWeight: '700',
    marginBottom: 6,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  sevBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    marginBottom: 12,
  },
  textArea: {
    minHeight: 100,
    textAlignVertical: 'top',
  },
  anonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 14,
  },
  submitBtn: {
    backgroundColor: '#e11d48',
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
  },
});
