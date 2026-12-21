import { useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import { api, type NotebookItem, type User } from "./lib/api";
import { auth } from "./lib/firebase";
import { AuthView } from "./components/AuthView";
import { HomeView } from "./components/HomeView";
import { WorkspaceView } from "./components/WorkspaceView";
import { SettingsModal } from "./components/SettingsModal";

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [notebooks, setNotebooks] = useState<NotebookItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [settingsTab, setSettingsTab] = useState<"providers" | "local" | "privacy" | "usage" | null>(null);

  const loadNotebooks = async () => {
    const res = await api<{ notebooks: NotebookItem[] }>("/notebooks");
    setNotebooks(res.notebooks);
  };

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then(async (res) => {
        setUser(res.user);
        await loadNotebooks();
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setBooting(false));
  }, []);

  const handleAuthed = async (u: User) => {
    setUser(u);
    await loadNotebooks();
  };

  const handleCreateNotebook = async (title = "Untitled notebook") => {
    const res = await api<{ notebook: NotebookItem }>("/notebooks", {
      method: "POST",
      body: JSON.stringify({ title }),
    });
    setNotebooks((prev) => [res.notebook, ...prev]);
    setActiveId(res.notebook.id);
  };

  const handleOpenNewNotebook = async (id: string) => {
    await loadNotebooks();
    setActiveId(id);
  };

  const handleDeleteNotebook = async (id: string) => {
    await api(`/notebooks/${id}`, { method: "DELETE" });
    setNotebooks((prev) => prev.filter((n) => n.id !== id));
    if (activeId === id) setActiveId(null);
  };

  const handleLogout = async () => {
    if (auth) await signOut(auth).catch(() => {});
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    setUser(null);
    setNotebooks([]);
    setActiveId(null);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#131316] flex items-center justify-center text-sm text-[#989aa6]">
        Loading NoteSync V2…
      </div>
    );
  }

  if (!user) return <AuthView onAuthed={(u) => void handleAuthed(u)} />;

  const activeNotebook = notebooks.find((n) => n.id === activeId) ?? null;

  return (
    <>
      {activeNotebook ? (
        <WorkspaceView
          user={user}
          notebook={activeNotebook}
          onBack={() => {
            setActiveId(null);
            void loadNotebooks();
          }}
          onNotebookUpdated={(updated) =>
            setNotebooks((prev) => prev.map((n) => (n.id === updated.id ? { ...n, ...updated } : n)))
          }
          onNotebookDeleted={() => {
            setNotebooks((prev) => prev.filter((n) => n.id !== activeNotebook.id));
            setActiveId(null);
          }}
          onCreateNotebook={() => void handleCreateNotebook()}
          onOpenSettings={(tab = "providers") => setSettingsTab(tab)}
        />
      ) : (
        <HomeView
          user={user}
          notebooks={notebooks}
          onCreateNotebook={(t) => void handleCreateNotebook(t)}
          onOpenNotebook={(id) => setActiveId(id)}
          onOpenNewNotebook={(id) => void handleOpenNewNotebook(id)}
          onDeleteNotebook={(id) => void handleDeleteNotebook(id)}
          onOpenSettings={(tab = "providers") => setSettingsTab(tab)}
          onLogout={() => void handleLogout()}
        />
      )}

      {settingsTab && <SettingsModal initialTab={settingsTab} onClose={() => setSettingsTab(null)} />}
    </>
  );
}
