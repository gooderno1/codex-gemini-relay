using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Only regular, single-link local files. Hold every directory without write or
// delete sharing through the operation so a junction or rename cannot retarget it.
public static class ScopedTextFile {
    const uint Read = 0x80000000, Write = 0x40000000, Attributes = 0x80;
    const uint OpenExisting = 3, CreateNew = 1;
    const uint NoFollow = 0x200000, Directory = 0x02000000;
    const int Limit = 262144;
    [StructLayout(LayoutKind.Sequential)]
    struct Info {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint Volume, LengthHigh, LengthLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder name, uint size, uint flags);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle handle, int kind, ref byte delete, uint length);

    static void Check(SafeFileHandle file, string path, bool directory) {
        Info info;
        if (!GetFileInformationByHandle(file, out info)) throw new Win32Exception();
        if ((info.Attributes & 0x400) != 0 || directory != ((info.Attributes & 0x10) != 0) || (!directory && info.Links != 1))
            throw new IOException("Unsupported link or file type");
        var actual = new StringBuilder(32768);
        uint length = GetFinalPathNameByHandle(file, actual, (uint)actual.Capacity, 0);
        if (length == 0 || length >= actual.Capacity) throw new IOException("Cannot verify file identity");
        string expected = @"\\?\" + path;
        if (!String.Equals(actual.ToString().TrimEnd('\\'), expected.TrimEnd('\\'), StringComparison.Ordinal))
            throw new IOException("Filesystem path does not match its authorized spelling");
    }
    static byte[] ReadAll(FileStream stream) {
        if (stream.Length > Limit) throw new IOException("File exceeds text tool limit");
        byte[] data = new byte[(int)stream.Length];
        int pos = 0;
        while (pos < data.Length) {
            int count = stream.Read(data,pos,data.Length-pos);
            if (count == 0) throw new EndOfStreamException();
            pos += count;
        }
        return data;
    }
    static void Store(FileStream stream, byte[] bytes) {
        stream.Position=0;
        stream.Write(bytes,0,bytes.Length);
        stream.SetLength(bytes.Length);
        stream.Flush(true);
    }
    public static string Execute(string path, bool write, string text) {
        if (path != Path.GetFullPath(path) || !System.Text.RegularExpressions.Regex.IsMatch(path, @"^[A-Z]:\\"))
            throw new IOException("Expected an absolute local path");
        var drive = new DriveInfo(Path.GetPathRoot(path));
        if (drive.DriveType != DriveType.Fixed) throw new IOException("Local fixed drive required");
        var chain = new Stack<string>();
        for (var dir = new DirectoryInfo(Path.GetDirectoryName(path)); dir != null; dir = dir.Parent)
            chain.Push(dir.FullName);
        var locks = new Stack<SafeFileHandle>();
        var utf8 = new UTF8Encoding(false,true);
        try {
            foreach (string parent in chain) {
                var locked = CreateFile(parent,Attributes,1,IntPtr.Zero,OpenExisting,NoFollow|Directory,IntPtr.Zero);
                if (locked.IsInvalid) { int error=Marshal.GetLastWin32Error(); locked.Dispose(); throw new Win32Exception(error); }
                locks.Push(locked);
                Check(locked,parent,true);
            }
            byte[] replacement = write ? utf8.GetBytes(text) : null;
            if (write && replacement.Length > Limit) throw new IOException("Text exceeds tool limit");
            var file = CreateFile(path,write ? Read|Write : Read,write ? 0u : 1u,IntPtr.Zero,OpenExisting,NoFollow,IntPtr.Zero);
            bool created = false;
            if (file.IsInvalid) {
                int error=Marshal.GetLastWin32Error();
                file.Dispose();
                if (!write || error!=2) throw new Win32Exception(error);
                file=CreateFile(path,Read|Write|0x10000,0,IntPtr.Zero,CreateNew,NoFollow,IntPtr.Zero);
                if (file.IsInvalid) { error=Marshal.GetLastWin32Error(); file.Dispose(); throw new Win32Exception(error); }
                created=true;
            }
            using(file) {
                using(var stream=new FileStream(file,write ? FileAccess.ReadWrite : FileAccess.Read)) {
                    try {
                        Check(file,path,false);
                        byte[] before=ReadAll(stream);
                        string previous=utf8.GetString(before);
                        if (!write) return previous;
                        try {
                            Store(stream,replacement);
                            stream.Position=0;
                            return utf8.GetString(ReadAll(stream));
                        } catch {if (!created) Store(stream,before);throw;}
                    } catch {
                        byte remove=1;
                        if (created && !SetFileInformationByHandle(file,4,ref remove,1)) throw new Win32Exception();
                        throw;
                    }
                }
            }
        } finally {foreach(var handle in locks) handle.Dispose();}
    }
}
