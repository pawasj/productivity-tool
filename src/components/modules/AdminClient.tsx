"use client";

import { useState, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase";
import { Shield, UserPlus, Users, Mail, X, Check, Crown, User, Calendar, Link2, CheckCircle2, AlertCircle, Settings, Briefcase, Eye, Loader2, FileText } from "lucide-react";
import type { Profile, AppModule } from "@/lib/types";
import { ALL_MODULES, MODULE_LABELS } from "@/lib/types";
import { formatDate } from "@/lib/utils";
import HRAdminClient from "@/components/admin/HRAdminClient";
import SalaryStructureFields from "@/components/admin/SalaryStructureFields";
import { emptySalary, hasSalary, type SalaryStructure } from "@/lib/salary";

interface Props { members: Profile[]; currentUser: Profile; }

export default function AdminClient({ members: initialMembers, currentUser }: Props) {
  const [adminTab, setAdminTab] = useState<"team" | "hr">("team");
  const [members, setMembers] = useState<Profile[]>(initialMembers);
  const [calConnected, setCalConnected] = useState(!!currentUser.google_calendar_email);
  const [calEmail, setCalEmail] = useState(currentUser.google_calendar_email || "");
  const searchParams = useSearchParams();

  useEffect(() => {
    if (searchParams.get("cal_connected") === "1") {
      setCalConnected(true);
      // Re-fetch own profile to get email
      const supabase = createClient();
      supabase.from("profiles").select("google_calendar_email").eq("id", currentUser.id).single().then(({ data }) => {
        if (data?.google_calendar_email) setCalEmail(data.google_calendar_email as string);
      });
    }
  }, [searchParams]);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<"member" | "admin" | "hrms">("member");
  const [inviteSalary, setInviteSalary] = useState<SalaryStructure>(() => emptySalary(new Date().toISOString().slice(0, 7)));
  const [showInviteSalary, setShowInviteSalary] = useState(false);
  const [showFormer, setShowFormer] = useState(false);
  const [offboarding, setOffboarding] = useState<{ member: Profile; exit_date: string; reason: string } | null>(null);
  const [offboardSaving, setOffboardSaving] = useState(false);
  const [invitePassword, setInvitePassword] = useState("");
  const [inviteDept, setInviteDept] = useState("");
  const [inviteDesignation, setInviteDesignation] = useState("");
  const [inviteEmploymentType, setInviteEmploymentType] = useState("full_time");
  const [inviteManager, setInviteManager] = useState("");
  const [inviteAccessLevels, setInviteAccessLevels] = useState<AppModule[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Access level editor state (for existing members)
  const [editingAccess, setEditingAccess] = useState<Profile | null>(null);
  // Full-profile viewer
  const [viewingMember, setViewingMember] = useState<Profile | null>(null);
  const [memberData, setMemberData] = useState<{ profile?: Record<string, unknown> | null; details?: Record<string, unknown> | null; bank?: Record<string, unknown> | null; documents?: Record<string, unknown>[]; leaves?: Record<string, unknown>[] } | null>(null);
  const [loadingMember, setLoadingMember] = useState(false);
  const [editAccessLevels, setEditAccessLevels] = useState<AppModule[]>([]);
  const [savingAccess, setSavingAccess] = useState(false);

  const supabase = createClient();

  async function saveAccessLevels() {
    if (!editingAccess) return;
    setSavingAccess(true);
    const { data } = await supabase.from("profiles")
      .update({ access_levels: editAccessLevels })
      .eq("id", editingAccess.id)
      .select().single();
    if (data) setMembers(members.map(m => m.id === editingAccess.id ? data as Profile : m));
    setSavingAccess(false);
    setEditingAccess(null);
  }

  async function inviteMember() {
    if (!inviteEmail.trim() || !inviteName.trim() || !invitePassword.trim()) return;
    setSaving(true);
    setMessage(null);

    const res = await fetch("/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: inviteEmail.trim(),
        password: invitePassword,
        full_name: inviteName.trim(),
        role: inviteRole,
        department: inviteDept.trim() || null,
        designation: inviteDesignation.trim() || null,
        employment_type: inviteEmploymentType,
        reporting_manager_id: inviteManager || null,
        access_levels: inviteAccessLevels,
        salary: hasSalary(inviteSalary) ? inviteSalary : undefined,
      }),
    });

    const result = await res.json();

    if (!res.ok) {
      setMessage({ type: "error", text: result.error || "Failed to create user" });
      setSaving(false);
      return;
    }

    const { data: profile } = await supabase.from("profiles").select("*").eq("id", result.user.id).single();
    if (profile) setMembers([...members, profile as Profile]);

    setMessage(result.warning
      ? { type: "error", text: result.warning }
      : { type: "success", text: `User ${inviteEmail} created${result.salarySaved ? " with their salary structure" : ""}. They can log in immediately at bombaycontentcompany.com with the password you set.` });
    setInviteSalary(emptySalary(new Date().toISOString().slice(0, 7)));
    setShowInviteSalary(false);
    setSaving(false);
    setShowInvite(false);
    setInviteEmail(""); setInviteName(""); setInvitePassword(""); setInviteRole("member");
    setInviteDept(""); setInviteDesignation(""); setInviteEmploymentType("full_time"); setInviteManager(""); setInviteAccessLevels([]);
  }

  async function setRole(member: Profile, newRole: Profile["role"]) {
    if (newRole === member.role) return;
    if (newRole === "admin" && !confirm(`Make ${member.full_name} an admin? Admins can see and change everything, including salaries and KYC.`)) return;
    const { data, error } = await supabase.from("profiles").update({ role: newRole }).eq("id", member.id).select().single();
    if (error) { alert(`Couldn't change role: ${error.message}`); return; }
    if (data) setMembers(members.map((m) => m.id === member.id ? data as Profile : m));
  }

  async function setEmploymentStatus(member: Profile, action: "discontinue" | "reactivate", exit_date?: string, exit_reason?: string) {
    setOffboardSaving(true);
    const res = await fetch("/api/admin/employee-status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: member.id, action, exit_date, exit_reason }),
    });
    const json = await res.json().catch(() => ({}));
    setOffboardSaving(false);
    if (!res.ok || json.error) { alert(json.error || "Couldn't update employment status"); return false; }
    setMembers(members.map(m => m.id === member.id ? json.profile as Profile : m));
    return true;
  }

  async function removeUser(member: Profile) {
    // Deleting erases them from salary history, leaves and documents. Most of
    // the time "Discontinue" is what's wanted, so say so before going further.
    const typed = prompt(
      `Permanently delete ${member.full_name}?\n\n` +
      `This deletes their account and removes them from salary history, leave records and documents. It cannot be undone.\n\n` +
      `If they've left the company, use "Discontinue" instead — it blocks sign-in but keeps their records.\n\n` +
      `To delete anyway, type their name exactly:`,
    );
    if (typed === null) return;
    if (typed.trim().toLowerCase() !== (member.full_name || "").trim().toLowerCase()) {
      alert("The name didn't match, so nothing was deleted.");
      return;
    }
    const res = await fetch("/api/admin/delete-user", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: member.id }),
    });
    const json = await res.json();
    if (!res.ok || json.error) { alert(json.error || "Failed to remove user"); return; }
    setMembers(members.filter(m => m.id !== member.id));
  }

  async function changeEmail(member: Profile) {
    const next = prompt(`New email for ${member.full_name}:`, member.email);
    if (!next || next.trim().toLowerCase() === member.email.toLowerCase()) return;
    const res = await fetch("/api/admin/update-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: member.id, email: next.trim() }),
    });
    const json = await res.json();
    if (!res.ok || json.error) { alert(json.error || "Failed to update email"); return; }
    setMembers(members.map(m => m.id === member.id ? { ...m, email: json.email } : m));
    setMessage({ type: "success", text: `${member.full_name} can now log in with ${json.email}.` });
  }

  async function openMemberProfile(member: Profile) {
    setViewingMember(member);
    setMemberData(null);
    setLoadingMember(true);
    try {
      const res = await fetch(`/api/admin/member-profile?user_id=${member.id}`);
      const json = await res.json();
      if (json.error) alert(json.error);
      else setMemberData(json);
    } finally { setLoadingMember(false); }
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center">
              <Shield className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Admin Panel</h1>
              <p className="text-sm text-slate-400">Manage team members and access</p>
            </div>
          </div>
          <button onClick={() => setShowInvite(true)}
            className="flex items-center gap-2 bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors">
            <UserPlus className="w-4 h-4" /> Add Member
          </button>
        </div>

        {/* Admin Tabs */}
        <div className="flex gap-1 bg-slate-100 rounded-xl p-1 w-fit mb-6">
          <button onClick={() => setAdminTab("team")}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${adminTab === "team" ? "bg-white text-indigo-700 shadow-sm" : "text-slate-600 hover:text-slate-800"}`}>
            <Users className="w-4 h-4" /> Team & Access
          </button>
          <button onClick={() => setAdminTab("hr")}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${adminTab === "hr" ? "bg-white text-indigo-700 shadow-sm" : "text-slate-600 hover:text-slate-800"}`}>
            <Briefcase className="w-4 h-4" /> HR Management
          </button>
        </div>

        {message && (
          <div className={`mb-4 p-3 rounded-lg text-sm flex items-center gap-2 ${
            message.type === "success" ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-rose-50 text-rose-700 border border-rose-200"
          }`}>
            {message.type === "success" ? <Check className="w-4 h-4" /> : <X className="w-4 h-4" />}
            {message.text}
          </div>
        )}

        {/* HR Management Tab */}
        {adminTab === "hr" && (
          <HRAdminClient adminProfile={currentUser} members={members} />
        )}

        {adminTab === "team" && (<>

        {/* Stats */}
        <div className="grid grid-cols-3 gap-4 mb-6">
          {[
            { label: "Total Members", value: members.length, icon: Users, color: "indigo" },
            { label: "Admins", value: members.filter((m) => m.role === "admin").length, icon: Crown, color: "amber" },
            { label: "Team Members", value: members.filter((m) => m.role !== "admin").length, icon: User, color: "emerald" },
          ].map(({ label, value, icon: Icon, color }) => (
            <div key={label} className={`bg-${color}-50 border border-${color}-100 rounded-xl p-4`}>
              <div className={`w-8 h-8 bg-${color}-100 rounded-lg flex items-center justify-center mb-2`}>
                <Icon className={`w-4 h-4 text-${color}-600`} />
              </div>
              <p className="text-2xl font-bold text-slate-900">{value}</p>
              <p className={`text-xs text-${color}-600 font-medium`}>{label}</p>
            </div>
          ))}
        </div>

        {/* Google Calendar Section */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 mb-6">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-9 h-9 bg-blue-50 rounded-xl flex items-center justify-center">
              <Calendar className="w-4.5 h-4.5 text-blue-600" style={{ width: 18, height: 18 }} />
            </div>
            <div>
              <h2 className="font-semibold text-slate-800">Google Calendar</h2>
              <p className="text-xs text-slate-400">Connect your calendar to see upcoming meetings in the Overview</p>
            </div>
          </div>

          {searchParams.get("cal_error") && (
            <div className="mb-3 flex items-center gap-2 text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {searchParams.get("cal_error") === "access_denied" ? "Calendar access was denied." : "Failed to connect calendar. Please try again."}
            </div>
          )}

          {calConnected ? (
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 flex-1">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Connected as <strong>{calEmail}</strong>
              </div>
              <a href="/api/auth/google-calendar"
                className="text-xs text-slate-500 hover:text-slate-700 border border-slate-200 px-3 py-2 rounded-lg hover:bg-slate-50 transition-colors">
                Reconnect
              </a>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <p className="text-sm text-slate-500 flex-1">Connect your Google account to see upcoming meetings on your Overview.</p>
              <a href="/api/auth/google-calendar"
                className="flex items-center gap-2 bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors shrink-0">
                <Link2 className="w-4 h-4" /> Connect Google Calendar
              </a>
            </div>
          )}
        </div>

        {/* Members Table */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-500" />
            <h2 className="font-semibold text-slate-800">Team Members</h2>
            {members.some(m => m.employment_status === "discontinued") && (
              <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer">
                <input type="checkbox" checked={showFormer} onChange={e => setShowFormer(e.target.checked)} className="accent-indigo-600" />
                Show former employees ({members.filter(m => m.employment_status === "discontinued").length})
              </label>
            )}
          </div>
          <div className="overflow-x-auto">
          <table className="w-full min-w-[700px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                <th className="text-left px-5 py-2.5 text-xs font-semibold text-slate-500">Name</th>
                <th className="text-left px-5 py-2.5 text-xs font-semibold text-slate-500">Email</th>
                <th className="text-left px-5 py-2.5 text-xs font-semibold text-slate-500">Role</th>
                <th className="text-left px-5 py-2.5 text-xs font-semibold text-slate-500">Joined</th>
                <th className="text-left px-5 py-2.5 text-xs font-semibold text-slate-500">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {members.filter(m => showFormer || m.employment_status !== "discontinued").map((member) => (
                <tr key={member.id} className={`hover:bg-slate-50 transition-colors ${member.employment_status === "discontinued" ? "opacity-60" : ""}`}>
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-700 font-semibold text-sm">
                        {member.full_name?.charAt(0)?.toUpperCase() || "?"}
                      </div>
                      <div>
                        <p className="text-sm font-medium text-slate-900">{member.full_name}</p>
                        {member.id === currentUser.id && <p className="text-xs text-indigo-500">You</p>}
                        {member.employment_status === "discontinued" && (
                          <p className="text-xs text-rose-600">
                            Discontinued{member.exit_date ? ` · left ${formatDate(member.exit_date)}` : ""}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-3">
                    <button onClick={() => changeEmail(member)} title="Click to change this user's login email"
                      className="flex items-center gap-1.5 text-sm text-slate-600 hover:text-indigo-600 group/email">
                      <Mail className="w-3.5 h-3.5 text-slate-400" />
                      {member.email}
                      <Settings className="w-3 h-3 text-slate-300 opacity-0 group-hover/email:opacity-100 transition-opacity" />
                    </button>
                  </td>
                  <td className="px-5 py-3">
                    <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium ${
                      member.role === "admin" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-600"
                    }`}>
                      {member.role === "admin" ? <Crown className="w-3 h-3" /> : <User className="w-3 h-3" />}
                      {member.role}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-sm text-slate-400">{formatDate(member.created_at)}</td>
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => openMemberProfile(member)}
                        className="text-xs text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1"
                        title="View everything this member has filled in"
                      >
                        <Eye className="w-3 h-3" /> Profile
                      </button>
                      <button
                        onClick={() => { setEditingAccess(member); setEditAccessLevels(member.access_levels || []); }}
                        className="text-xs text-slate-600 hover:text-indigo-700 border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1"
                        title="View & edit module access"
                      >
                        <Settings className="w-3 h-3" />
                        Access
                        <span className="text-[10px] font-semibold text-indigo-500">
                          {member.role === "admin" ? "All" : (member.access_levels?.length ?? 0)}
                        </span>
                      </button>
                      {member.id !== currentUser.id && (
                        <>
                          <select value={member.role} onChange={e => setRole(member, e.target.value as Profile["role"])}
                            title="Role"
                            className="text-xs text-indigo-700 border border-slate-200 hover:border-indigo-300 bg-white px-2 py-1 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-400">
                            <option value="member">Member</option>
                            <option value="hrms">HRMS</option>
                            <option value="admin">Admin</option>
                          </select>
                          {member.employment_status === "discontinued" ? (
                            <button
                              onClick={() => { if (confirm(`Reactivate ${member.full_name}? They'll be able to sign in again and salaries will resume.`)) setEmploymentStatus(member, "reactivate"); }}
                              className="text-xs text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50 px-2.5 py-1 rounded-lg transition-colors">
                              Reactivate
                            </button>
                          ) : (
                            <button
                              onClick={() => setOffboarding({ member, exit_date: new Date().toISOString().slice(0, 10), reason: "" })}
                              className="text-xs text-amber-600 hover:text-amber-800 hover:bg-amber-50 px-2.5 py-1 rounded-lg transition-colors">
                              Discontinue
                            </button>
                          )}
                          <button
                            onClick={() => removeUser(member)}
                            className="text-xs text-rose-500 hover:text-rose-700 hover:bg-rose-50 px-2.5 py-1 rounded-lg transition-colors"
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>

        </>)}

        {offboarding && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={() => setOffboarding(null)}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="font-semibold text-slate-900">Discontinue {offboarding.member.full_name}</h3>
              <p className="text-xs text-slate-500 mt-0.5">For someone who has left the company</p>
            </div>
            <div className="p-5 space-y-4">
              <ul className="text-sm text-slate-600 space-y-1.5 list-disc pl-5">
                <li>They can no longer sign in</li>
                <li>Salaries stop being pre-filled after their last month</li>
                <li>Salary history, leaves and documents are kept</li>
                <li>You can reactivate them later</li>
              </ul>
              <label className="block">
                <span className="block text-xs font-medium text-slate-600 mb-1">Last working day</span>
                <input type="date" value={offboarding.exit_date}
                  onChange={e => setOffboarding({ ...offboarding, exit_date: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </label>
              <label className="block">
                <span className="block text-xs font-medium text-slate-600 mb-1">Reason <span className="text-slate-400">(optional, admins only)</span></span>
                <input value={offboarding.reason} onChange={e => setOffboarding({ ...offboarding, reason: e.target.value })}
                  placeholder="e.g. Resigned, contract ended"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </label>
            </div>
            <div className="flex gap-2 px-5 py-4 border-t border-slate-100">
              <button onClick={() => setOffboarding(null)} className="flex-1 py-2.5 text-sm text-slate-600 hover:bg-slate-100 rounded-lg">Cancel</button>
              <button disabled={offboardSaving}
                onClick={async () => {
                  if (await setEmploymentStatus(offboarding.member, "discontinue", offboarding.exit_date, offboarding.reason)) setOffboarding(null);
                }}
                className="flex-1 py-2.5 text-sm font-medium bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:opacity-60">
                {offboardSaving ? "Discontinuing…" : "Discontinue"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Invite Modal */}
        {showInvite && (
          <div className="fixed inset-0 bg-black/30 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl animate-fade-in flex flex-col max-h-[90vh]">
              <div className="flex items-center justify-between p-5 border-b border-slate-100 shrink-0">
                <div className="flex items-center gap-2">
                  <UserPlus className="w-4 h-4 text-indigo-600" />
                  <h3 className="font-semibold text-slate-900">Add Team Member</h3>
                </div>
                <button onClick={() => setShowInvite(false)} className="p-1.5 hover:bg-slate-100 rounded-lg">
                  <X className="w-4 h-4 text-slate-500" />
                </button>
              </div>
              <div className="p-5 space-y-4 overflow-y-auto flex-1">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Full Name</label>
                  <input value={inviteName} onChange={(e) => setInviteName(e.target.value)}
                    placeholder="Priya Sharma"
                    className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Email Address</label>
                  <input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="priya@bccmedia.com"
                    className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Temporary Password</label>
                  <input type="password" value={invitePassword} onChange={(e) => setInvitePassword(e.target.value)}
                    placeholder="They can change this after login"
                    className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Department</label>
                    <input value={inviteDept} onChange={e => setInviteDept(e.target.value)}
                      placeholder="e.g. Social Media"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Designation</label>
                    <input value={inviteDesignation} onChange={e => setInviteDesignation(e.target.value)}
                      placeholder="e.g. Social Media Manager"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Employment Type</label>
                    <select value={inviteEmploymentType} onChange={e => setInviteEmploymentType(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                      <option value="full_time">Full-Time</option>
                      <option value="intern">Intern</option>
                      <option value="part_time">Part-Time</option>
                      <option value="freelancer">Freelancer</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Reporting Manager</label>
                  <select value={inviteManager} onChange={e => setInviteManager(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                    <option value="">No reporting manager</option>
                    {members.map(m => <option key={m.id} value={m.id}>{m.full_name} {m.designation ? `(${m.designation})` : ""}</option>)}
                  </select>
                  <p className="text-xs text-slate-400 mt-1">These fields will be locked and cannot be edited by the user.</p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Role</label>
                  <div className="flex gap-2">
                    {(["member", "hrms", "admin"] as const).map((r) => (
                      <button key={r} onClick={() => setInviteRole(r)}
                        className={`flex-1 py-2 rounded-lg text-sm font-medium border transition-colors ${
                          inviteRole === r ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-600 border-slate-200 hover:border-indigo-300"
                        }`}>
                        {r === "admin" ? "Admin" : r === "hrms" ? "HRMS" : "Member"}
                      </button>
                    ))}
                  </div>
                  {inviteRole === "hrms" && (
                    <p className="text-xs text-slate-500 mt-1.5">
                      HRMS can add new team members, nothing else. People they add start with no access until an admin grants it.
                    </p>
                  )}
                </div>
                {inviteRole !== "admin" && (
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2">Module Access</label>
                    <div className="grid grid-cols-2 gap-2">
                      {ALL_MODULES.filter(m => m !== "admin_access").map(mod => {
                        const checked = inviteAccessLevels.includes(mod);
                        return (
                          <label key={mod} className={`flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer transition-colors ${checked ? "border-indigo-300 bg-indigo-50" : "border-slate-200 hover:bg-slate-50"}`}>
                            <input type="checkbox" checked={checked}
                              onChange={e => setInviteAccessLevels(prev => e.target.checked ? [...prev, mod] : prev.filter(m => m !== mod))}
                              className="w-3.5 h-3.5 rounded accent-indigo-600" />
                            <span className={`text-xs font-medium ${checked ? "text-indigo-700" : "text-slate-600"}`}>{MODULE_LABELS[mod]}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="border border-slate-200 rounded-xl">
                  <button type="button" onClick={() => setShowInviteSalary(v => !v)}
                    className="w-full flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-700">
                    <span>Salary {hasSalary(inviteSalary) && <span className="text-xs font-normal text-emerald-600">· added</span>}</span>
                    <span className="text-xs text-slate-400">{showInviteSalary ? "Hide ▲" : "Add salary & breakdown ▼"}</span>
                  </button>
                  {showInviteSalary && (
                    <div className="px-4 pb-4">
                      <SalaryStructureFields value={inviteSalary} onChange={setInviteSalary} />
                    </div>
                  )}
                </div>
              </div>
              <div className="flex gap-3 p-5 border-t border-slate-100 shrink-0">
                <button onClick={() => setShowInvite(false)} className="flex-1 py-2.5 text-sm text-slate-600 hover:bg-slate-100 rounded-lg transition-colors">Cancel</button>
                <button onClick={inviteMember}
                  disabled={saving || !inviteEmail.trim() || !inviteName.trim() || !invitePassword.trim()}
                  className="flex-1 py-2.5 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors">
                  {saving ? "Creating…" : "Create Account"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Access Level Edit Modal */}
        {editingAccess && (
          <div className="fixed inset-0 bg-black/30 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl">
              <div className="flex items-center justify-between p-5 border-b border-slate-100">
                <div>
                  <h3 className="font-semibold text-slate-900">Module Access — {editingAccess.full_name}</h3>
                  <p className="text-xs text-slate-400 mt-0.5">Choose which modules this user can access</p>
                </div>
                <button onClick={() => setEditingAccess(null)} className="p-1.5 hover:bg-slate-100 rounded-lg">
                  <X className="w-4 h-4 text-slate-500" />
                </button>
              </div>
              <div className="p-5">
                <div className="grid grid-cols-2 gap-2">
                  {ALL_MODULES.map(mod => {
                    const checked = editAccessLevels.includes(mod);
                    return (
                      <label key={mod} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg border cursor-pointer transition-colors ${checked ? "border-indigo-300 bg-indigo-50" : "border-slate-200 hover:bg-slate-50"}`}>
                        <input type="checkbox" checked={checked}
                          onChange={e => setEditAccessLevels(prev => e.target.checked ? [...prev, mod] : prev.filter(m => m !== mod))}
                          className="w-3.5 h-3.5 rounded accent-indigo-600" />
                        <span className={`text-xs font-medium ${checked ? "text-indigo-700" : "text-slate-600"}`}>{MODULE_LABELS[mod]}</span>
                      </label>
                    );
                  })}
                </div>
                <p className="text-xs text-slate-400 mt-3">Admins have full access regardless of this setting.</p>
              </div>
              <div className="flex gap-3 p-5 border-t border-slate-100">
                <button onClick={() => setEditingAccess(null)} className="flex-1 py-2.5 text-sm text-slate-600 hover:bg-slate-100 rounded-lg">Cancel</button>
                <button onClick={saveAccessLevels} disabled={savingAccess}
                  className="flex-1 py-2.5 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 disabled:opacity-50 flex items-center justify-center gap-2">
                  {savingAccess ? <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin inline-block" /> : <Check className="w-3.5 h-3.5" />}
                  Save Access
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Member full-profile viewer */}
        {viewingMember && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
              <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold">
                    {viewingMember.full_name?.charAt(0)?.toUpperCase()}
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-900">{viewingMember.full_name}</h3>
                    <p className="text-xs text-slate-400">{viewingMember.email}</p>
                  </div>
                </div>
                <button onClick={() => setViewingMember(null)}><X className="w-4 h-4 text-slate-400" /></button>
              </div>

              <div className="overflow-y-auto flex-1 p-6 space-y-5 text-sm">
                {loadingMember ? (
                  <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-emerald-400" /></div>
                ) : memberData && (() => {
                  const s2 = (v: unknown) => (v == null || v === "" ? "—" : String(v));
                  const prof = (memberData.profile || {}) as Record<string, unknown>;
                  const det = (memberData.details || {}) as Record<string, unknown>;
                  const bank = (memberData.bank || {}) as Record<string, unknown>;
                  const docs = (memberData.documents || []) as Record<string, unknown>[];
                  const leaves = (memberData.leaves || []) as Record<string, unknown>[];
                  const Field = ({ label, value }: { label: string; value: unknown }) => (
                    <div><p className="text-xs text-slate-400">{label}</p><p className="text-slate-800 font-medium">{s2(value)}</p></div>
                  );
                  return (
                    <>
                      <section>
                        <p className="text-xs font-bold text-slate-500 uppercase tracking-wide mb-2">💼 Work</p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 rounded-xl p-4">
                          <Field label="Designation" value={prof.designation} />
                          <Field label="Department" value={prof.department} />
                          <Field label="Employment Type" value={String(prof.employment_type || "").replace("_", " ")} />
                          <Field label="Employee ID" value={prof.employee_id} />
                          <Field label="Date of Joining" value={prof.date_of_joining} />
                          <Field label="Phone" value={prof.phone} />
                        </div>
                      </section>

                      <section>
                        <p className="text-xs font-bold text-slate-500 uppercase tracking-wide mb-2">❤️ Personal</p>
                        {memberData.details ? (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 rounded-xl p-4">
                            <Field label="Personal Email" value={det.personal_email} />
                            <Field label="Date of Birth" value={det.date_of_birth} />
                            <Field label="Blood Group" value={det.blood_group} />
                            <Field label="Emergency Contact" value={det.emergency_contact_name} />
                            <Field label="Emergency Phone" value={det.emergency_contact_phone} />
                            <Field label="City" value={det.permanent_city} />
                            <div className="col-span-2 sm:col-span-3">
                              <p className="text-xs text-slate-400">Permanent Address</p>
                              <p className="text-slate-800 font-medium">{[det.permanent_address_line1, det.permanent_address_line2, det.permanent_city, det.permanent_state, det.permanent_pincode].filter(Boolean).join(", ") || "—"}</p>
                            </div>
                          </div>
                        ) : <p className="text-xs text-slate-400 italic">Not filled in yet</p>}
                      </section>

                      <section>
                        <p className="text-xs font-bold text-slate-500 uppercase tracking-wide mb-2">🏦 Bank & Payroll</p>
                        {memberData.bank ? (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 rounded-xl p-4">
                            <Field label="Account Holder" value={bank.account_holder_name} />
                            <Field label="Bank" value={bank.bank_name} />
                            <Field label="Account No." value={bank.account_number} />
                            <Field label="IFSC" value={bank.ifsc_code} />
                            <Field label="UPI ID" value={bank.upi_id} />
                            <Field label="Account Type" value={bank.account_type} />
                          </div>
                        ) : <p className="text-xs text-slate-400 italic">Not filled in yet</p>}
                      </section>

                      <section>
                        <p className="text-xs font-bold text-slate-500 uppercase tracking-wide mb-2">📄 Documents ({docs.length})</p>
                        {docs.length === 0 ? <p className="text-xs text-slate-400 italic">No documents uploaded</p> : (
                          <div className="space-y-1.5">
                            {docs.map((d, i) => (
                              <a key={i} href={String(d.file_url || "#")} target="_blank" rel="noopener noreferrer"
                                className="flex items-center gap-2 p-2.5 bg-slate-50 hover:bg-indigo-50 rounded-lg text-slate-700 hover:text-indigo-700">
                                <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                                <span className="font-medium capitalize">{String(d.doc_type || "").replace("_", " ")}</span>
                                {Boolean(d.doc_label) && <span className="text-xs text-slate-400">· {String(d.doc_label)}</span>}
                                {d.verified === true && <span className="ml-auto text-xs text-emerald-600 font-medium">✓ Verified</span>}
                              </a>
                            ))}
                          </div>
                        )}
                      </section>

                      <section>
                        <p className="text-xs font-bold text-slate-500 uppercase tracking-wide mb-2">🌴 Recent Leaves ({leaves.length})</p>
                        {leaves.length === 0 ? <p className="text-xs text-slate-400 italic">No leave applications</p> : (
                          <div className="space-y-1">
                            {leaves.slice(0, 8).map((l, i) => (
                              <div key={i} className="flex items-center justify-between p-2 bg-slate-50 rounded-lg text-xs">
                                <span className="capitalize font-medium text-slate-700">{String(l.leave_type)} · {String(l.days)} day{Number(l.days) !== 1 ? "s" : ""}</span>
                                <span className="text-slate-400">{String(l.from_date)} → {String(l.to_date)}</span>
                                <span className={`px-2 py-0.5 rounded-full font-medium ${l.status === "approved" ? "bg-emerald-100 text-emerald-700" : l.status === "pending" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-500"}`}>{String(l.status)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
