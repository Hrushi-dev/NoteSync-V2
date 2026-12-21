import { useEffect, useState } from "react";
import { api, type NotebookItem, type User } from "./lib/api";
import { AuthView } from "./components/AuthView";
import { HomeView } from "./components/HomeView";
import { WorkspaceView } from "./components/WorkspaceView";
import { SettingsModal } from "./components/SettingsModal";

const ENTERED_KEY = "notesync_entered";

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [entered, setEntered] = useState(() => sessionStorage.getItem(ENTERED_KEY) === "1");
  const [entering, setEntering] = useState(false);
  const [enterError, setEnterError] = useState<string | null>(null);
  const [notebooks, setNotebooks] = useState<NotebookItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [settingsTab, setSettingsTab] = useState<"providers" | "local" | "privacy" | "usage" | null>(null);

  const loadNotebooks = async () => {
    const res = await api<{ notebooks: NotebookItem[] }>("/notebooks");
    setNotebooks(res.notebooks);
  };

  const enterWorkspace = async () => {
    setEntering(true);
    setEnterError(null);
    try {
      const res = await api<{ user: User }>("/auth/me");
      setUser(res.user);
      await loadNotebooks();
      sessionStorage.setItem(ENTERED_KEY, "1");
      setEntered(true);
    } catch (err) {
      setEnterError((err as Error).message || "Could not connect to the NoteSync API (is port 4000 running?)");
    } finally {
      setEntering(false);
    }
  };

  useEffect(() => {
    if (entered && !user) {
      void enterWorkspace();
    }
  }, [entered]);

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

  const handleBackToWelcome = async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    sessionStorage.removeItem(ENTERED_KEY);
    setEntered(false);
    setUser(null);
    setNotebooks([]);
    setActiveId(null);
  };

  if (!entered || !user) {
    return <AuthView onEnter={() => void enterWorkspace()} loading={entering} error={enterError} />;
  }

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
          onLogout={() => void handleBackToWelcome()}
        />
      )}

      {settingsTab && <SettingsModal initialTab={settingsTab} onClose={() => setSettingsTab(null)} />}
    </>
  );
}
