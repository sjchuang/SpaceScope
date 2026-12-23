// SpaceScope's fast folder scanner for Windows.
//
// Listing a folder with FindFirstFileEx already returns the size and dates of everything in it,
// so nothing has to be asked about each file separately. That, and listing many folders at the
// same time, is what makes this many times faster than going through Node's file system calls.
//
// Usage: spacescope-scan.exe <folder> [maxFilesPerFolder]
//
// The result is written to standard output as a stream of records (little-endian):
//   'D' id:u32 parent:u32 created:f64 modified:f64 name      a folder (the root has parent 0xFFFFFFFF)
//   'X' id:u32                                               that folder could not be read
//   'F' parent:u32 size:f64 created:f64 modified:f64 name    a file
//   'A' parent:u32 count:u32 size:f64                        the many small files of a folder, merged
//   'E'                                                      end of a complete scan
// A name is its length in bytes (u16) followed by UTF-8. Times are milliseconds since 1970.
// A folder's 'D' record always comes before anything that refers to it.
//
// Exit codes: 0 done, 2 the folder itself could not be read, 3 wrong arguments.
//
// Built with the C# compiler that ships with Windows (see scripts/build-native.mjs), so it needs
// nothing installed on the user's computer.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class ScanHelper
{
    // Pack = 4: the dates are pairs of 32-bit numbers in the real structure, so nothing may be padded to 8 bytes
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode, Pack = 4)]
    struct WIN32_FIND_DATA
    {
        public uint dwFileAttributes;
        public long ftCreationTime;
        public long ftLastAccessTime;
        public long ftLastWriteTime;
        public uint nFileSizeHigh;
        public uint nFileSizeLow;
        public uint dwReserved0;
        public uint dwReserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string cFileName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string cAlternateFileName;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindFirstFileExW(string lpFileName, int fInfoLevelId, out WIN32_FIND_DATA lpFindFileData,
        int fSearchOp, IntPtr lpSearchFilter, int dwAdditionalFlags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool FindNextFileW(IntPtr hFindFile, out WIN32_FIND_DATA lpFindFileData);

    [DllImport("kernel32.dll")]
    static extern bool FindClose(IntPtr hFindFile);

    const uint ATTRIBUTE_DIRECTORY = 0x10;
    const uint ATTRIBUTE_REPARSE_POINT = 0x400;
    const uint TAG_MOUNT_POINT = 0xA0000003;
    const uint TAG_SYMLINK = 0xA000000C;
    const int INFO_BASIC = 1;          // FindExInfoBasic: skips the 8.3 short names
    const int LARGE_FETCH = 2;         // FIND_FIRST_EX_LARGE_FETCH: fewer round trips to the file system
    const int ERROR_FILE_NOT_FOUND = 2;
    const int ERROR_NO_MORE_FILES = 18;
    static readonly IntPtr INVALID_HANDLE = new IntPtr(-1);
    const long EPOCH_AS_FILETIME = 116444736000000000L;

    struct Job { public string Path; public uint Id; }
    struct FileEntry { public string Name; public double Size; public long Created; public long Modified; }

    static readonly Queue<Job> queue = new Queue<Job>();
    static readonly object queueLock = new object();
    static int unfinished;             // folders queued or being listed
    static int nextId;
    static int maxFiles = 500;
    static Stream output;
    static readonly object outputLock = new object();
    static volatile bool broken;       // the reader went away: stop quietly

    static double ToUnixMs(long fileTime)
    {
        return fileTime <= EPOCH_AS_FILETIME ? 0 : (fileTime - EPOCH_AS_FILETIME) / 10000.0;
    }

    /** Paths longer than 260 characters need the \\?\ form */
    static string Extended(string path)
    {
        if (path.StartsWith(@"\\?\")) return path;
        if (path.StartsWith(@"\\")) return @"\\?\UNC\" + path.Substring(2);
        return @"\\?\" + path;
    }

    static void WriteName(BinaryWriter writer, string name)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(name);
        writer.Write((ushort)bytes.Length);
        writer.Write(bytes);
    }

    static void Flush(MemoryStream buffer)
    {
        if (buffer.Length == 0) return;
        lock (outputLock)
        {
            try { output.Write(buffer.GetBuffer(), 0, (int)buffer.Length); }
            catch (IOException) { broken = true; }
        }
        buffer.SetLength(0);
    }

    static void ListFolder(Job job, MemoryStream buffer, BinaryWriter writer, List<FileEntry> files, List<Job> children)
    {
        files.Clear();
        children.Clear();

        string folder = job.Path.EndsWith(@"\") ? job.Path : job.Path + @"\";
        WIN32_FIND_DATA data;
        IntPtr handle = FindFirstFileExW(Extended(folder) + "*", INFO_BASIC, out data, 0, IntPtr.Zero, LARGE_FETCH);
        if (handle == INVALID_HANDLE)
        {
            // An empty drive root reports "file not found"; everything else means it cannot be read
            if (Marshal.GetLastWin32Error() != ERROR_FILE_NOT_FOUND)
            {
                writer.Write((byte)'X');
                writer.Write(job.Id);
            }
            Flush(buffer);
            return;
        }

        bool complete = false;
        try
        {
            do
            {
                string name = data.cFileName;
                if (name == "." || name == "..") continue;

                bool reparse = (data.dwFileAttributes & ATTRIBUTE_REPARSE_POINT) != 0;
                // Links and junctions are not followed, so nothing is counted twice and loops are impossible
                if (reparse && (data.dwReserved0 == TAG_SYMLINK || data.dwReserved0 == TAG_MOUNT_POINT)) continue;

                if ((data.dwFileAttributes & ATTRIBUTE_DIRECTORY) != 0)
                {
                    Job child;
                    child.Path = folder + name;
                    child.Id = (uint)Interlocked.Increment(ref nextId);
                    children.Add(child);
                    writer.Write((byte)'D');
                    writer.Write(child.Id);
                    writer.Write(job.Id);
                    writer.Write(ToUnixMs(data.ftCreationTime));
                    writer.Write(ToUnixMs(data.ftLastWriteTime));
                    WriteName(writer, name);
                }
                else
                {
                    FileEntry file;
                    file.Name = name;
                    file.Size = ((ulong)data.nFileSizeHigh << 32) | data.nFileSizeLow;
                    file.Created = data.ftCreationTime;
                    file.Modified = data.ftLastWriteTime;
                    files.Add(file);
                }
            } while (FindNextFileW(handle, out data));
            complete = Marshal.GetLastWin32Error() == ERROR_NO_MORE_FILES;
        }
        finally
        {
            FindClose(handle);
        }
        if (!complete && files.Count == 0 && children.Count == 0)
        {
            writer.Write((byte)'X');
            writer.Write(job.Id);
        }

        int kept = files.Count;
        if (files.Count > maxFiles)
        {
            // Keep the largest files and merge the rest into one record
            files.Sort(delegate (FileEntry a, FileEntry b)
            {
                int bySize = b.Size.CompareTo(a.Size);
                return bySize != 0 ? bySize : string.CompareOrdinal(a.Name, b.Name);
            });
            kept = maxFiles;
            double rest = 0;
            for (int i = kept; i < files.Count; i++) rest += files[i].Size;
            writer.Write((byte)'A');
            writer.Write(job.Id);
            writer.Write((uint)(files.Count - kept));
            writer.Write(rest);
        }
        for (int i = 0; i < kept; i++)
        {
            FileEntry file = files[i];
            writer.Write((byte)'F');
            writer.Write(job.Id);
            writer.Write(file.Size);
            writer.Write(ToUnixMs(file.Created));
            writer.Write(ToUnixMs(file.Modified));
            WriteName(writer, file.Name);
        }

        // Written before the subfolders are handed out, so their records can only come later
        Flush(buffer);

        if (children.Count > 0)
        {
            lock (queueLock)
            {
                unfinished += children.Count;
                foreach (Job child in children) queue.Enqueue(child);
                Monitor.PulseAll(queueLock);
            }
        }
    }

    static void Work()
    {
        MemoryStream buffer = new MemoryStream(1 << 16);
        BinaryWriter writer = new BinaryWriter(buffer);
        List<FileEntry> files = new List<FileEntry>();
        List<Job> children = new List<Job>();
        for (;;)
        {
            Job job;
            lock (queueLock)
            {
                while (queue.Count == 0)
                {
                    if (unfinished == 0 || broken) return;
                    Monitor.Wait(queueLock);
                }
                job = queue.Dequeue();
            }
            try
            {
                if (!broken) ListFolder(job, buffer, writer, files, children);
            }
            catch (Exception)
            {
                buffer.SetLength(0);
                writer.Write((byte)'X');
                writer.Write(job.Id);
                Flush(buffer);
            }
            lock (queueLock)
            {
                unfinished--;
                if (unfinished == 0 || broken) Monitor.PulseAll(queueLock);
            }
        }
    }

    static int Main(string[] args)
    {
        if (args.Length < 1) return 3;
        if (args.Length > 1 && (!int.TryParse(args[1], out maxFiles) || maxFiles < 1)) return 3;

        string root;
        DirectoryInfo info;
        try
        {
            root = Path.GetFullPath(args[0]);
            info = new DirectoryInfo(root);
            if (!info.Exists) return 2;
            // The folder that was asked for has to be readable; anything below it may be skipped
            WIN32_FIND_DATA probe;
            string folder = root.EndsWith(@"\") ? root : root + @"\";
            IntPtr handle = FindFirstFileExW(Extended(folder) + "*", INFO_BASIC, out probe, 0, IntPtr.Zero, 0);
            if (handle == INVALID_HANDLE)
            {
                if (Marshal.GetLastWin32Error() != ERROR_FILE_NOT_FOUND) return 2;
            }
            else FindClose(handle);
        }
        catch (Exception)
        {
            return 2;
        }

        output = new BufferedStream(Console.OpenStandardOutput(), 1 << 20);

        MemoryStream head = new MemoryStream();
        BinaryWriter headWriter = new BinaryWriter(head);
        headWriter.Write((byte)'D');
        headWriter.Write((uint)0);
        headWriter.Write(0xFFFFFFFF);
        double created = 0, modified = 0;
        try
        {
            created = ToUnixMs(info.CreationTimeUtc.ToFileTimeUtc());
            modified = ToUnixMs(info.LastWriteTimeUtc.ToFileTimeUtc());
        }
        catch (Exception) { }
        headWriter.Write(created);
        headWriter.Write(modified);
        WriteName(headWriter, "");
        Flush(head);

        Job first;
        first.Path = root;
        first.Id = 0;
        queue.Enqueue(first);
        unfinished = 1;

        int threadCount = Math.Max(2, Math.Min(16, Environment.ProcessorCount));
        Thread[] threads = new Thread[threadCount];
        for (int i = 0; i < threadCount; i++)
        {
            threads[i] = new Thread(Work, 1 << 20);
            threads[i].Start();
        }
        foreach (Thread thread in threads) thread.Join();
        if (broken) return 0;

        try
        {
            output.WriteByte((byte)'E');
            output.Flush();
        }
        catch (IOException) { }
        return 0;
    }
}
