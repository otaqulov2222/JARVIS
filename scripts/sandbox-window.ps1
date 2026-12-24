<#
  J.A.R.V.I.S. Phase 2.0.3 — Dedicated WPF Safe UI Automation Sandbox Window
  Title MUST be exact: JARVIS-SAFE-SANDBOX

  Built with Windows PowerShell 5.1 + WPF (PresentationFramework / WindowsBase)
  so every control exposes native first-class UI Automation providers:
    - Button       (btnConfirm)  -> InvokePattern
    - CheckBox     (chkFeature)  -> TogglePattern
    - RadioButton  (radOptionA)  -> SelectionItemPattern
    - TextBox      (txtInput)    -> ValuePattern
    - ComboBox     (cmbItems)    -> ExpandCollapsePattern
    - TreeViewItem (treePanel)   -> ExpandCollapsePattern
    - PasswordBox  (txtSecret)   -> IsPassword=True (MUST be refused!)

  State snapshots are written atomically as strict UTF-8 WITHOUT BOM to
  ~/.jarvis/sandbox-state.json preserving the exact 12-field schema.
#>

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

$stateDir = Join-Path $env:USERPROFILE '.jarvis'
if (-not (Test-Path $stateDir)) { New-Item -ItemType Directory -Path $stateDir -Force | Out-Null }
$stateFile = Join-Path $stateDir 'sandbox-state.json'

$script:buttonClicks = 0
$script:comboDroppedDown = $false
$script:windowHwnd = [int64]0

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="JARVIS-SAFE-SANDBOX"
        Width="520" Height="460"
        WindowStartupLocation="CenterScreen"
        ResizeMode="NoResize"
        Topmost="True"
        Background="#F8FAFC">
  <StackPanel Margin="20">
    <TextBlock Text="J.A.R.V.I.S. WPF Safe UI Automation Sandbox"
               FontSize="15" FontWeight="SemiBold" Margin="0,0,0,12"
               AutomationProperties.AutomationId="lblTitle"
               AutomationProperties.Name="SandboxHeader" />

    <TextBlock Text="TextBox (ValuePattern):" Margin="0,0,0,4" />
    <TextBox x:Name="txtInput"
             Height="26" Margin="0,0,0,10"
             AutomationProperties.AutomationId="txtInput"
             AutomationProperties.Name="SandboxTextInput" />

    <TextBlock Text="PasswordBox (IsPassword=True, MUST BE REFUSED):" Margin="0,0,0,4" />
    <PasswordBox x:Name="txtSecret"
                 Height="26" Margin="0,0,0,12"
                 AutomationProperties.AutomationId="txtSecret"
                 AutomationProperties.Name="SandboxPasswordField" />

    <StackPanel Orientation="Horizontal" Margin="0,0,0,12">
      <CheckBox x:Name="chkFeature"
                Content="EnableFeature" Margin="0,0,28,0"
                VerticalContentAlignment="Center"
                AutomationProperties.AutomationId="chkFeature"
                AutomationProperties.Name="SandboxCheckBox" />
      <RadioButton x:Name="radOptionA"
                   Content="OptionAlpha"
                   VerticalContentAlignment="Center"
                   AutomationProperties.AutomationId="radOptionA"
                   AutomationProperties.Name="SandboxRadioButton" />
    </StackPanel>

    <Grid Margin="0,0,0,12">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="*" />
        <ColumnDefinition Width="16" />
        <ColumnDefinition Width="*" />
      </Grid.ColumnDefinitions>

      <StackPanel Grid.Column="0">
        <TextBlock Text="ComboBox (ExpandCollapsePattern):" Margin="0,0,0,4" />
        <ComboBox x:Name="cmbItems"
                  Height="28" Margin="0,0,0,14"
                  AutomationProperties.AutomationId="cmbItems"
                  AutomationProperties.Name="SandboxComboBox">
          <ComboBoxItem Content="Alpha" AutomationProperties.AutomationId="cmbItemAlpha" />
          <ComboBoxItem Content="Beta" AutomationProperties.AutomationId="cmbItemBeta" />
          <ComboBoxItem Content="Gamma" AutomationProperties.AutomationId="cmbItemGamma" />
        </ComboBox>

        <Button x:Name="btnConfirm"
                Content="RunAction"
                Width="150" Height="34" HorizontalAlignment="Left"
                AutomationProperties.AutomationId="btnConfirm"
                AutomationProperties.Name="SandboxButton" />
      </StackPanel>

      <StackPanel Grid.Column="2">
        <TextBlock Text="TreeViewItem (ExpandCollapsePattern):" Margin="0,0,0,4" />
        <TreeView x:Name="treeRoot" Height="106"
                  AutomationProperties.AutomationId="treeRoot"
                  AutomationProperties.Name="SandboxTreeView">
          <TreeViewItem x:Name="treePanel"
                        Header="DetailsPanel"
                        IsExpanded="False"
                        AutomationProperties.AutomationId="treePanel"
                        AutomationProperties.Name="DetailsPanel">
            <TreeViewItem Header="ItemOne" AutomationProperties.AutomationId="treeItemOne" />
            <TreeViewItem Header="ItemTwo" AutomationProperties.AutomationId="treeItemTwo" />
          </TreeViewItem>
        </TreeView>
      </StackPanel>
    </Grid>

    <Border BorderBrush="#CBD5E1" BorderThickness="1" Background="#FFFFFF" Padding="10" Margin="0,8,0,0">
      <TextBlock x:Name="lblStatus"
                 Text="Initializing WPF sandbox..."
                 FontFamily="Consolas" FontSize="11.5"
                 TextWrapping="Wrap"
                 AutomationProperties.AutomationId="lblStatus"
                 AutomationProperties.Name="SandboxStatus" />
    </Border>
  </StackPanel>
</Window>
'@

$reader = New-Object System.Xml.XmlNodeReader($xaml)
$window = [System.Windows.Markup.XamlReader]::Load($reader)

$txtInput   = $window.FindName('txtInput')
$txtSecret  = $window.FindName('txtSecret')
$chkFeature = $window.FindName('chkFeature')
$radOptionA = $window.FindName('radOptionA')
$cmbItems   = $window.FindName('cmbItems')
$btnConfirm = $window.FindName('btnConfirm')
$treePanel  = $window.FindName('treePanel')
$lblStatus  = $window.FindName('lblStatus')

function Get-ComboSelectedText {
  if ($null -eq $cmbItems.SelectedItem) { return '' }
  if ($cmbItems.SelectedItem -is [System.Windows.Controls.ComboBoxItem]) {
    return [string]$cmbItems.SelectedItem.Content
  }
  return [string]$cmbItems.SelectedItem
}

function Write-SandboxState {
  if ($script:windowHwnd -le 0) {
    $helper = New-Object System.Windows.Interop.WindowInteropHelper($window)
    $script:windowHwnd = [int64]$helper.Handle
  }
  if ($script:windowHwnd -le 0) { return }

  $obj = [ordered]@{
    title            = [string]$window.Title
    pid              = [int]$PID
    hwnd             = [int64]$script:windowHwnd
    buttonClicks     = [int]$script:buttonClicks
    buttonText       = [string]$btnConfirm.Content
    checkBoxChecked  = [bool]($chkFeature.IsChecked -eq $true)
    radioSelected    = [bool]($radOptionA.IsChecked -eq $true)
    textValue        = [string]$txtInput.Text
    comboSelected    = [string](Get-ComboSelectedText)
    comboDroppedDown = [bool]$script:comboDroppedDown
    treeExpanded     = [bool]$treePanel.IsExpanded
    updatedAt        = (Get-Date).ToString('o')
  }

  # Strict UTF-8 WITHOUT BOM (PowerShell 5.1 Set-Content -Encoding UTF8 always adds EF BB BF).
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $json = [string]($obj | ConvertTo-Json -Compress -Depth 2)
  $tmpFile = "$stateFile.tmp.$PID.$([guid]::NewGuid().ToString('N'))"
  try {
    [System.IO.File]::WriteAllText($tmpFile, $json, $utf8NoBom)
    if (Test-Path $stateFile) {
      # PowerShell 5.1 coerces $null to "" for [string] params; [NullString]::Value passes real C# null.
      [System.IO.File]::Replace($tmpFile, $stateFile, [NullString]::Value, $true)
    } else {
      [System.IO.File]::Move($tmpFile, $stateFile)
    }
  } catch {
    if (Test-Path $tmpFile) { Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue }
    throw
  }

  $lblStatus.Text = "HWND=$($obj.hwnd) PID=$($obj.pid)`nClicks=$($obj.buttonClicks) Check=$($obj.checkBoxChecked) Radio=$($obj.radioSelected)`nText='$($obj.textValue)' Combo='$($obj.comboSelected)' DropOpen=$($obj.comboDroppedDown) TreeExpanded=$($obj.treeExpanded)"
}

$btnConfirm.Add_Click({
  $script:buttonClicks++
  $btnConfirm.Content = "Invoked: $($script:buttonClicks)"
  Write-SandboxState
})
$chkFeature.Add_Checked({ Write-SandboxState })
$chkFeature.Add_Unchecked({ Write-SandboxState })
$radOptionA.Add_Checked({ Write-SandboxState })
$radOptionA.Add_Unchecked({ Write-SandboxState })
$txtInput.Add_TextChanged({ Write-SandboxState })
$cmbItems.Add_SelectionChanged({ Write-SandboxState })
$cmbItems.Add_DropDownOpened({ $script:comboDroppedDown = $true; Write-SandboxState })
$cmbItems.Add_DropDownClosed({ $script:comboDroppedDown = $false; Write-SandboxState })
$treePanel.Add_Expanded({ Write-SandboxState })
$treePanel.Add_Collapsed({ Write-SandboxState })

$window.Add_ContentRendered({
  $helper = New-Object System.Windows.Interop.WindowInteropHelper($window)
  $script:windowHwnd = [int64]$helper.Handle
  $window.Activate() | Out-Null
  Write-SandboxState
  Write-Host "JARVIS-SAFE-SANDBOX (WPF) ready: HWND=$($script:windowHwnd) PID=$PID"
  Write-Host "State file: $stateFile"
})

$window.Add_Closed({
  Write-Host 'JARVIS-SAFE-SANDBOX (WPF) closed.'
})

[void]$window.ShowDialog()
