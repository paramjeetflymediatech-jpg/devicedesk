import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Modal,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { useTheme } from '../../utils/ThemeContext';
import { fetchGrievancesApi, updateGrievanceApi, deleteGrievanceApi } from '../../utils/api';
import { sweetAlert } from '../../utils/sweetAlert';
import { formatIstDateTime } from '../../utils/dateUtils';

const STATUS_OPTIONS = ['ALL', 'SUBMITTED', 'UNDER_REVIEW', 'ACTION_TAKEN', 'RESOLVED', 'DISMISSED'];
const REVIEW_STATUSES = ['SUBMITTED', 'UNDER_REVIEW', 'ACTION_TAKEN', 'RESOLVED', 'DISMISSED'];

const STATUS_STYLE = {
  SUBMITTED: { bg: '#dbeafe', text: '#1d4ed8', label: 'Submitted' },
  UNDER_REVIEW: { bg: '#fef3c7', text: '#b45309', label: 'Under Review' },
  ACTION_TAKEN: { bg: '#ede9fe', text: '#6d28d9', label: 'Action Taken' },
  RESOLVED: { bg: '#dcfce7', text: '#15803d', label: 'Resolved' },
  DISMISSED: { bg: '#f1f5f9', text: '#475569', label: 'Dismissed' },
};

export default function ManageGrievances({ currentUser, onBack }) {
  const { isDark, themeColors } = useTheme();
  const [grievances, setGrievances] = useState([]);
  const [metrics, setMetrics] = useState({ total: 0, submitted: 0, under_review: 0, resolved: 0, urgent_open: 0 });
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  const [selected, setSelected] = useState(null);
  const [reviewStatus, setReviewStatus] = useState('UNDER_REVIEW');
  const [reviewNotes, setReviewNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchGrievancesApi({ role: 'ADMIN' });
      if (res?.success) {
        setGrievances(res.grievances || []);
        if (res.metrics) setMetrics(res.metrics);
      }
    } catch (err) {
      console.warn('ManageGrievances load error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filtered = useMemo(() => {
    return grievances.filter((g) => {
      if (statusFilter !== 'ALL' && g.status !== statusFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${g.subject || ''} ${g.description || ''} ${g.reporter_name || ''} ${g.reported_against_name || ''} ${g.category || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [grievances, statusFilter, search]);

  const openReview = (g) => {
    setSelected(g);
    setReviewStatus(g.status || 'UNDER_REVIEW');
    setReviewNotes(g.hr_notes || '');
  };

  const handleSaveReview = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const res = await updateGrievanceApi(selected.id, {
        status: reviewStatus,
        hr_notes: reviewNotes,
        reviewed_by: currentUser?.id || 'HR_ADMIN',
      });
      if (res?.success) {
        setSelected(null);
        sweetAlert({ title: 'Updated', text: 'Grievance review status updated.', type: 'success' });
        loadData();
      } else {
        sweetAlert({ title: 'Error', text: res?.error || 'Update failed.', type: 'error' });
      }
    } catch (err) {
      sweetAlert({ title: 'Error', text: err?.message || 'Update failed.', type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (g) => {
    sweetAlert({
      title: 'Delete Grievance?',
      text: `Remove "${g.subject}" permanently?`,
      type: 'warning',
      showCancel: true,
      onConfirm: async () => {
        try {
          const res = await deleteGrievanceApi(g.id);
          if (res?.success) {
            loadData();
          }
        } catch (e) {}
      },
    });
  };

  return (
    <View style={{ flex: 1, backgroundColor: themeColors.background }}>
      <View style={[styles.header, { backgroundColor: themeColors.card, borderBottomColor: themeColors.border }]}>
        {onBack && (
          <TouchableOpacity onPress={onBack} style={[styles.backBtn, { borderColor: themeColors.border }]}>
            <Text style={{ fontSize: 12.5, fontWeight: '700', color: themeColors.textPrimary }}>← Back</Text>
          </TouchableOpacity>
        )}
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 17, fontWeight: '800', color: themeColors.textPrimary }}>⚖️ Workplace Grievances</Text>
          <Text style={{ fontSize: 11, color: themeColors.textSecondary }}>Confidential HR Review Desk</Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={loadData} colors={['#e11d48']} />}
      >
        {/* Metrics */}
        <View style={styles.metricsRow}>
          <View style={[styles.metricBox, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
            <Text style={[styles.metricVal, { color: '#2563eb' }]}>{metrics.total || grievances.length}</Text>
            <Text style={[styles.metricLbl, { color: themeColors.textSecondary }]}>Total</Text>
          </View>
          <View style={[styles.metricBox, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
            <Text style={[styles.metricVal, { color: '#d97706' }]}>{metrics.submitted || 0}</Text>
            <Text style={[styles.metricLbl, { color: themeColors.textSecondary }]}>New</Text>
          </View>
          <View style={[styles.metricBox, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
            <Text style={[styles.metricVal, { color: '#e11d48' }]}>{metrics.urgent_open || 0}</Text>
            <Text style={[styles.metricLbl, { color: themeColors.textSecondary }]}>Urgent</Text>
          </View>
          <View style={[styles.metricBox, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
            <Text style={[styles.metricVal, { color: '#16a34a' }]}>{metrics.resolved || 0}</Text>
            <Text style={[styles.metricLbl, { color: themeColors.textSecondary }]}>Resolved</Text>
          </View>
        </View>

        <TextInput
          style={[styles.searchInput, { backgroundColor: themeColors.card, color: themeColors.textPrimary, borderColor: themeColors.border }]}
          placeholder="Search subject, reporter, or colleague..."
          placeholderTextColor={themeColors.textSecondary}
          value={search}
          onChangeText={setSearch}
        />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {STATUS_OPTIONS.map((st) => {
              const active = statusFilter === st;
              return (
                <TouchableOpacity
                  key={st}
                  onPress={() => setStatusFilter(st)}
                  style={[
                    styles.filterChip,
                    {
                      backgroundColor: active ? '#e11d48' : themeColors.card,
                      borderColor: active ? '#e11d48' : themeColors.border,
                    },
                  ]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#ffffff' : themeColors.textPrimary }}>
                    {st.replace('_', ' ')}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>

        {loading && grievances.length === 0 ? (
          <ActivityIndicator size="large" color="#e11d48" style={{ marginTop: 30 }} />
        ) : filtered.length === 0 ? (
          <View style={[styles.card, { backgroundColor: themeColors.card, borderColor: themeColors.border, alignItems: 'center', padding: 28 }]}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: themeColors.textPrimary }}>No Grievances Found</Text>
          </View>
        ) : (
          filtered.map((g) => {
            const st = STATUS_STYLE[g.status] || STATUS_STYLE.SUBMITTED;
            return (
              <View key={g.id} style={[styles.card, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, backgroundColor: st.bg }}>
                    <Text style={{ fontSize: 10.5, fontWeight: '800', color: st.text }}>{st.label}</Text>
                  </View>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: g.severity === 'URGENT' || g.severity === 'HIGH' ? '#e11d48' : '#64748b' }}>
                    {g.severity}
                  </Text>
                </View>

                <Text style={{ fontSize: 15, fontWeight: '800', color: themeColors.textPrimary }}>{g.subject}</Text>
                <Text style={{ fontSize: 11.5, color: themeColors.textSecondary, marginTop: 2 }}>
                  Reporter: {g.is_anonymous ? '🔒 Anonymous' : (g.reporter_name || g.reporter_id)} • Target: {g.reported_against_name || 'General'}
                </Text>
                <Text style={{ fontSize: 12.5, color: themeColors.textPrimary, marginTop: 6, lineHeight: 18 }}>
                  {g.description}
                </Text>
                {g.created_at ? (
                  <Text style={{ fontSize: 10.5, color: themeColors.textSecondary, marginTop: 6 }}>
                    Submitted: {formatIstDateTime(g.created_at)}
                  </Text>
                ) : null}

                {g.hr_notes ? (
                  <View style={{ marginTop: 8, padding: 8, borderRadius: 8, backgroundColor: isDark ? '#0f172a' : '#f8fafc', borderWidth: 1, borderColor: themeColors.border }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#2563eb' }}>HR Notes:</Text>
                    <Text style={{ fontSize: 12, color: themeColors.textPrimary }}>{g.hr_notes}</Text>
                  </View>
                ) : null}

                <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                  <TouchableOpacity
                    onPress={() => openReview(g)}
                    style={[styles.actionBtn, { backgroundColor: '#2563eb', flex: 1 }]}
                  >
                    <Text style={{ color: '#ffffff', fontWeight: '700', fontSize: 12 }}>Review / Update</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => handleDelete(g)}
                    style={[styles.actionBtn, { backgroundColor: isDark ? '#450a0a' : '#fee2e2', paddingHorizontal: 14 }]}
                  >
                    <Text style={{ color: '#dc2626', fontWeight: '700', fontSize: 12 }}>Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      <Modal visible={!!selected} transparent animationType="fade" onRequestClose={() => setSelected(null)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalBox, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
            <Text style={{ fontSize: 16, fontWeight: '800', color: themeColors.textPrimary, marginBottom: 10 }}>
              Review Grievance
            </Text>
            <Text style={{ fontSize: 13, fontWeight: '700', color: themeColors.textPrimary, marginBottom: 10 }}>
              {selected?.subject}
            </Text>

            <Text style={{ fontSize: 12, fontWeight: '700', color: themeColors.textSecondary, marginBottom: 6 }}>Status</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {REVIEW_STATUSES.map((st) => {
                const active = reviewStatus === st;
                return (
                  <TouchableOpacity
                    key={st}
                    onPress={() => setReviewStatus(st)}
                    style={[
                      styles.filterChip,
                      {
                        backgroundColor: active ? '#2563eb' : (isDark ? '#0f172a' : '#f1f5f9'),
                        borderColor: active ? '#2563eb' : themeColors.border,
                      },
                    ]}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '700', color: active ? '#ffffff' : themeColors.textPrimary }}>
                      {st.replace('_', ' ')}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={{ fontSize: 12, fontWeight: '700', color: themeColors.textSecondary, marginBottom: 6 }}>HR Notes</Text>
            <TextInput
              style={[styles.notesInput, { backgroundColor: isDark ? '#0f172a' : '#f8fafc', color: themeColors.textPrimary, borderColor: themeColors.border }]}
              placeholder="Enter action taken or HR notes..."
              placeholderTextColor={themeColors.textSecondary}
              multiline
              numberOfLines={4}
              value={reviewNotes}
              onChangeText={setReviewNotes}
            />

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              <TouchableOpacity
                onPress={handleSaveReview}
                disabled={saving}
                style={[styles.actionBtn, { backgroundColor: '#16a34a', flex: 1, paddingVertical: 11 }]}
              >
                <Text style={{ color: '#ffffff', fontWeight: '800', fontSize: 13 }}>
                  {saving ? 'Saving...' : 'Save Review'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setSelected(null)}
                style={[styles.actionBtn, { backgroundColor: isDark ? '#334155' : '#e2e8f0', paddingHorizontal: 18, paddingVertical: 11 }]}
              >
                <Text style={{ color: themeColors.textPrimary, fontWeight: '700', fontSize: 13 }}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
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
  scrollContent: {
    padding: 14,
    paddingBottom: 32,
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 12,
  },
  metricBox: {
    flex: 1,
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
  },
  metricVal: {
    fontSize: 18,
    fontWeight: '800',
  },
  metricLbl: {
    fontSize: 10.5,
    fontWeight: '600',
    marginTop: 2,
  },
  searchInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    marginBottom: 10,
  },
  filterChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
  },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    marginBottom: 10,
  },
  actionBtn: {
    paddingVertical: 9,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'center',
    padding: 18,
  },
  modalBox: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
  },
  notesInput: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    minHeight: 90,
    textAlignVertical: 'top',
    fontSize: 13,
  },
});
