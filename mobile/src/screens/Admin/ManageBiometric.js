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
import { fetchBiometricStatusApi } from '../../utils/api';
import { formatIstTime } from '../../utils/dateUtils';

const FILTER_PERIODS = [
  { key: 'daily', label: 'Daily' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'monthly', label: 'Monthly' },
  { key: 'yearly', label: 'Yearly' },
  { key: 'all', label: 'All' },
];

export default function ManageBiometric({ onBack }) {
  const { isDark, themeColors } = useTheme();
  const [subTab, setSubTab] = useState('movements'); // 'movements' | 'inside' | 'logs'
  const [filterType, setFilterType] = useState('daily');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [devices, setDevices] = useState([]);
  const [currentlyInside, setCurrentlyInside] = useState([]);
  const [roomSummary, setRoomSummary] = useState([]);
  const [roomSessions, setRoomSessions] = useState([]);
  const [roomPunches, setRoomPunches] = useState([]);
  const [recentLogs, setRecentLogs] = useState([]);

  const [selectedEmp, setSelectedEmp] = useState(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchBiometricStatusApi({
        filterType,
        search: search.trim() || undefined,
      });
      if (res?.success) {
        setDevices(res.devices || []);
        setCurrentlyInside(res.currently_inside || []);
        setRoomSummary(res.room_summary || []);
        setRoomSessions(res.room_sessions || []);
        setRoomPunches(res.room_punches || []);
        setRecentLogs(res.recent_logs || []);
      }
    } catch (err) {
      console.warn('ManageBiometric fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, [filterType, search]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const onlineDevices = devices.filter((d) => d.is_online).length;

  const selectedSessions = useMemo(() => {
    if (!selectedEmp) return [];
    return roomSessions.filter(
      (s) =>
        String(s.employee_id) === String(selectedEmp.employee_id) &&
        String(s.attendance_date).slice(0, 10) === String(selectedEmp.attendance_date).slice(0, 10)
    );
  }, [selectedEmp, roomSessions]);

  const selectedPunches = useMemo(() => {
    if (!selectedEmp) return [];
    return roomPunches.filter(
      (p) =>
        String(p.employee_id) === String(selectedEmp.employee_id) &&
        String(p.attendance_date).slice(0, 10) === String(selectedEmp.attendance_date).slice(0, 10)
    );
  }, [selectedEmp, roomPunches]);

  const formatMins = (total) => {
    const m = Math.max(0, Number(total) || 0);
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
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
          <Text style={{ fontSize: 17, fontWeight: '800', color: themeColors.textPrimary }}>👆 Current Attendance & Biometric</Text>
          <Text style={{ fontSize: 11, color: themeColors.textSecondary }}>
            {onlineDevices}/{devices.length} Terminals Online • {currentlyInside.length} Inside Room
          </Text>
        </View>
      </View>

      {/* Top Sub-Tab Switcher */}
      <View style={[styles.segmentWrap, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
        {[
          { key: 'movements', label: `Movements (${roomSummary.length})` },
          { key: 'inside', label: `Inside (${currentlyInside.length})` },
          { key: 'logs', label: `Scans (${recentLogs.length})` },
        ].map((t) => {
          const active = subTab === t.key;
          return (
            <TouchableOpacity
              key={t.key}
              onPress={() => setSubTab(t.key)}
              style={[styles.segmentBtn, active && { backgroundColor: '#2563eb' }]}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: active ? '#ffffff' : themeColors.textSecondary }}>
                {t.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={loadStatus} colors={['#2563eb']} />}
      >
        {subTab === 'movements' && (
          <>
            <TextInput
              style={[styles.searchInput, { backgroundColor: themeColors.card, color: themeColors.textPrimary, borderColor: themeColors.border }]}
              placeholder="Search employee name, ID, or department..."
              placeholderTextColor={themeColors.textSecondary}
              value={search}
              onChangeText={setSearch}
              onSubmitEditing={loadStatus}
            />

            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {FILTER_PERIODS.map((p) => {
                  const active = filterType === p.key;
                  return (
                    <TouchableOpacity
                      key={p.key}
                      onPress={() => setFilterType(p.key)}
                      style={[
                        styles.filterChip,
                        {
                          backgroundColor: active ? '#2563eb' : themeColors.card,
                          borderColor: active ? '#2563eb' : themeColors.border,
                        },
                      ]}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#ffffff' : themeColors.textPrimary }}>
                        {p.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>

            {loading && roomSummary.length === 0 ? (
              <ActivityIndicator size="large" color="#2563eb" style={{ marginTop: 30 }} />
            ) : roomSummary.length === 0 ? (
              <View style={[styles.card, { backgroundColor: themeColors.card, borderColor: themeColors.border, alignItems: 'center', padding: 26 }]}>
                <Text style={{ fontSize: 14, fontWeight: '700', color: themeColors.textPrimary }}>No Biometric Movements Found</Text>
              </View>
            ) : (
              roomSummary.map((row, idx) => (
                <TouchableOpacity
                  key={`${row.employee_id}_${row.attendance_date}_${idx}`}
                  onPress={() => setSelectedEmp(row)}
                  style={[styles.card, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}
                  activeOpacity={0.8}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14.5, fontWeight: '800', color: themeColors.textPrimary }}>{row.employee_name}</Text>
                      <Text style={{ fontSize: 11, color: themeColors.textSecondary }}>
                        {row.department || 'Staff'} • {row.attendance_date} • Slot #{row.fingerprint_slot || '-'}
                      </Text>
                    </View>
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 10,
                        backgroundColor: row.current_room_status === 'INSIDE' ? '#dcfce7' : '#f1f5f9',
                      }}
                    >
                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: row.current_room_status === 'INSIDE' ? '#15803d' : '#475569' }}>
                        {row.current_room_status === 'INSIDE' ? '🟢 Inside' : '⚪ Outside'}
                      </Text>
                    </View>
                  </View>

                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: themeColors.border }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#16a34a' }}>In: {row.total_punch_in}x</Text>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#d97706' }}>Out: {row.total_punch_out}x</Text>
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#7c3aed' }}>Room: {formatMins(row.total_inside_minutes)}</Text>
                  </View>
                </TouchableOpacity>
              ))
            )}
          </>
        )}

        {subTab === 'inside' && (
          currentlyInside.length === 0 ? (
            <View style={[styles.card, { backgroundColor: themeColors.card, borderColor: themeColors.border, alignItems: 'center', padding: 26 }]}>
              <Text style={{ fontSize: 14, fontWeight: '700', color: themeColors.textPrimary }}>Nobody Currently Inside</Text>
            </View>
          ) : (
            currentlyInside.map((s, idx) => (
              <View key={s.id || idx} style={[styles.card, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
                <Text style={{ fontSize: 14.5, fontWeight: '800', color: themeColors.textPrimary }}>{s.employee_name}</Text>
                <Text style={{ fontSize: 11.5, color: themeColors.textSecondary, marginTop: 2 }}>{s.department || 'General'}</Text>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#16a34a', marginTop: 6 }}>
                  🟢 Entered at {formatIstTime(s.in_time)}
                </Text>
              </View>
            ))
          )
        )}

        {subTab === 'logs' && (
          recentLogs.map((l, idx) => (
            <View key={l.id || idx} style={[styles.card, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: l.action === 'PUNCH_IN' ? '#16a34a' : '#d97706' }}>{l.action}</Text>
                <Text style={{ fontSize: 11, color: themeColors.textSecondary }}>{formatIstTime(l.created_at)}</Text>
              </View>
              <Text style={{ fontSize: 12, color: themeColors.textPrimary, marginTop: 4 }}>{l.message}</Text>
            </View>
          ))
        )}
      </ScrollView>

      {/* Room Movements Modal */}
      <Modal visible={!!selectedEmp} transparent animationType="slide" onRequestClose={() => setSelectedEmp(null)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalBox, { backgroundColor: themeColors.card, borderColor: themeColors.border }]}>
            <Text style={{ fontSize: 16, fontWeight: '800', color: themeColors.textPrimary }}>
              {selectedEmp?.employee_name}
            </Text>
            <Text style={{ fontSize: 11.5, color: themeColors.textSecondary, marginBottom: 10 }}>
              {selectedEmp?.attendance_date} • Total Inside: {formatMins(selectedEmp?.total_inside_minutes)}
            </Text>

            <ScrollView style={{ maxHeight: 360 }}>
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: themeColors.textSecondary, marginBottom: 6 }}>
                ROOM STAYS ({selectedSessions.length})
              </Text>
              {selectedSessions.map((sess, idx) => {
                const isMissedOut =
                  sess.status === 'AUTO_CLOSED' ||
                  (sess.out_time && sess.attendance_date && String(sess.out_time).slice(0, 10) !== String(sess.attendance_date).slice(0, 10));
                return (
                  <View key={sess.id || idx} style={{ padding: 10, borderRadius: 10, borderWidth: 1, borderColor: themeColors.border, marginBottom: 8, backgroundColor: isDark ? '#0f172a' : '#f8fafc' }}>
                    <Text style={{ fontSize: 12.5, fontWeight: '700', color: themeColors.textPrimary }}>
                      Stay #{sess.session_number || idx + 1}: {formatIstTime(sess.in_time)} → {isMissedOut ? 'Missed Out (Auto Closed)' : (sess.out_time ? formatIstTime(sess.out_time) : 'Active')}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#7c3aed', fontWeight: '700', marginTop: 2 }}>
                      Duration: {isMissedOut ? 'Missed Out' : (sess.duration_minutes ? `${sess.duration_minutes} mins` : 'Active')}
                    </Text>
                  </View>
                );
              })}

              <Text style={{ fontSize: 11.5, fontWeight: '800', color: themeColors.textSecondary, marginTop: 8, marginBottom: 6 }}>
                RAW DOOR PUNCHES ({selectedPunches.length})
              </Text>
              {selectedPunches.map((p, idx) => (
                <View key={p.id || idx} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: themeColors.border }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: p.punch_type === 'PUNCH_IN' ? '#16a34a' : '#d97706' }}>
                    {p.punch_type} #{p.punch_number}
                  </Text>
                  <Text style={{ fontSize: 11.5, color: themeColors.textSecondary }}>{formatIstTime(p.punch_time)}</Text>
                </View>
              ))}
            </ScrollView>

            <TouchableOpacity
              onPress={() => setSelectedEmp(null)}
              style={{ marginTop: 12, paddingVertical: 11, borderRadius: 10, backgroundColor: '#2563eb', alignItems: 'center' }}
            >
              <Text style={{ color: '#ffffff', fontWeight: '800', fontSize: 13 }}>Close</Text>
            </TouchableOpacity>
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
  segmentWrap: {
    flexDirection: 'row',
    margin: 12,
    padding: 4,
    borderRadius: 12,
    borderWidth: 1,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    alignItems: 'center',
  },
  scrollContent: {
    paddingHorizontal: 14,
    paddingBottom: 30,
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
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
  },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    marginBottom: 10,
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
    maxHeight: '85%',
  },
});
